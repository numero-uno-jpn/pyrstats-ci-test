#!/usr/bin/env node
// Replays the recorded calls (traces/) against the converted C++ and compares the results with rStats.js's.
//
//   node tools/replay/run.mjs [--no-build] [--ulps N] [module-or-function-prefix ...]   (REPLAY_JOBS, REPLAY_TIMEOUT_MS)
//
// Writes port/REPLAY_REPORT.md. Per call the status is
//   exact        identical values (NaN = NaN, and -0 distinguished from 0)
//   close        numbers within N ulps (default 4), everything else identical
//   mismatch     a different value, structure or exception
//   unsupported  the call reached a construct the converter did not translate
//   crash / skip an unexpected C++ exception / no binding for the function
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGroup, groupExe, groupOf, loadModules, needsBuild, planGroups } from './groups.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const traces = path.join(repo, 'traces');
// (REPLAY_TAG: the outputs and the report of another build, beside the default ones; see groups.mjs)
const tag = process.env.REPLAY_TAG ? `-${process.env.REPLAY_TAG}` : '';
const outDir = path.join(repo, `build/replay-out${tag}`);
const reportPath = tag ? `build/REPLAY_REPORT${tag}.md` : 'port/REPLAY_REPORT.md';
// (REPLAY_EXE: another harness file, e.g. a slice built with -g while build/replay.exe is in use)
const exe = process.env.REPLAY_EXE ? path.resolve(process.env.REPLAY_EXE) : path.join(repo, 'build', process.platform === 'win32' ? 'replay.exe' : 'replay');
// (REPLAY_EXE_ARGS: a JSON array of arguments before the two files, for a harness run by an interpreter: tools/python)
const exeArgs = JSON.parse(process.env.REPLAY_EXE_ARGS ?? '[]');

const argv = process.argv.slice(2);
let build = true;
let ulpTol = 4;
// --single: one harness (build/replay.exe, from port/generated/_unity.cpp) for every function, as before the groups;
// otherwise the groups of tools/replay/groups.json build in a pipeline and each replays as soon as it is ready
let single = !fs.existsSync(path.join(here, 'groups.json')) || !fs.existsSync(path.join(repo, 'port/generated/_modules.json'));
const filters = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--no-build') build = false;
  else if (argv[i] === '--single') single = true;
  else if (argv[i] === '--ulps') ulpTol = Number(argv[++i]);
  else filters.push(argv[i]);
}

if (build && single) {
  const r = spawnSync(process.execPath, [path.join(repo, 'tools/build.mjs'), 'replay'], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

const files = walk(traces)
  .map((f) => path.relative(traces, f).replace(/\\/g, '/').replace(/\.jsonl$/, ''))
  .filter((id) => !filters.length || filters.some((p) => (p.startsWith('=') ? id === p.slice(1) : id.startsWith(p))));
// (incremental: only the functions selected are replayed; the outputs of the others stay, and the report below covers
// every function that has an output, so `run.mjs --no-build models/glm` refreshes glm's part of the whole report)
if (!filters.length) fs.rmSync(outDir, { recursive: true, force: true });
for (const id of files) {
  const out = path.join(outDir, `${id}.jsonl`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.rmSync(out, { force: true });
}
// One process per function, so that a call that never returns (a loop on a hole value) costs one function: after
// REPLAY_TIMEOUT_MS (default 60 s) the process is killed and the calls without a result count as "crash". The
// processes run REPLAY_JOBS at a time (default: the CPUs but one), the functions with the most calls first. With the
// groups, REPLAY_BUILD_JOBS (default 2) groups compile at a time and a group's functions join the queue when its
// executable is ready (or already up to date), so the replay of the first groups overlaps the compilation of the rest.

// ---------------------------------------------------------------------------------------------------------------
// Comparison

const f64 = new Float64Array(1);
const i64 = new BigInt64Array(f64.buffer);
function ordered(x) {
  f64[0] = x;
  const b = i64[0];
  return b < 0n ? -(b & 0x7fffffffffffffffn) : b;
}
function ulps(a, b) {
  if (Number.isNaN(a) && Number.isNaN(b)) return 0;
  if (Number.isNaN(a) || Number.isNaN(b)) return Infinity;
  if (a === b) return Object.is(a, b) ? 0 : 1; // -0 vs 0 counts as one ulp
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  const d = ordered(a) - ordered(b);
  return Number(d < 0n ? -d : d);
}
const isNumTag = (v) => typeof v === 'number' || (v && typeof v === 'object' && '$n' in v);
const numOf = (v) => (typeof v === 'number' ? v : { NaN: NaN, Infinity: Infinity, '-Infinity': -Infinity, '-0': -0 }[v.$n]);
const isUndef = (v) => v === undefined || (v && typeof v === 'object' && '$u' in v);

// Close by scale: a number that is not within ulpTol ulps but whose difference is within scaleTol of the largest
// magnitude among the expected numbers of the same array or object (its siblings). A value that should be 0 (a
// gradient at the optimum, an error estimate) is the residue of a cancellation: 2.1e-9 against -2.1e-9 is a huge
// number of ulps but nothing beside a sibling of 0.5. Counted apart from close ("close-scale"), with the largest
// such relative difference per function, so that it does not hide anything silently.
const scaleTol = 1e-8;
function scaleOf(children) {
  let m = 0;
  for (const c of children) {
    if (!isNumTag(c)) continue;
    const x = Math.abs(numOf(c));
    if (Number.isFinite(x) && x > m) m = x;
  }
  return m;
}

// { ulp: max ulps over the numbers that are not close by scale, diff: path of the first structural difference,
//   sc: the largest relative difference (to the scale) among the numbers that are close only by scale }
function worse(w, r) {
  if (r.ulp > w.ulp) w = { ...r, sc: w.sc };
  if (r.sc && (!w.sc || r.sc.rel > w.sc.rel)) w = { ...w, sc: r.sc };
  return w;
}
function compare(e, a, p = '', scale = 0) {
  if (isNumTag(e) && isNumTag(a)) {
    const x = numOf(e);
    const y = numOf(a);
    const u = ulps(x, y);
    if (u > ulpTol && u !== Infinity && scale > 0 && Math.abs(x - y) <= scaleTol * scale) {
      return { ulp: 0, sc: { rel: Math.abs(x - y) / scale, ulp: u, at: p, e, a } };
    }
    return { ulp: u, at: p, e, a };
  }
  if (isUndef(e) && isUndef(a)) return { ulp: 0 };
  // (null and undefined are both an empty js::Opt in the C++: not a difference here)
  if ((isUndef(e) || e === null) && (isUndef(a) || a === null)) return { ulp: 0 };
  if (e && typeof e === 'object' && '$fn' in e) return { ulp: 0 };
  if (e === null || a === null || typeof e !== 'object' || typeof a !== 'object') {
    return e === a ? { ulp: 0 } : { diff: p || '(value)', e, a };
  }
  if (Array.isArray(e) !== Array.isArray(a)) return { diff: p, e, a };
  if (Array.isArray(e)) {
    if (e.length !== a.length) return { diff: `${p}.length`, e: e.length, a: a.length };
    const s = scaleOf(e);
    let worst = { ulp: 0 };
    for (let i = 0; i < e.length; i++) {
      const r = compare(e[i], a[i], `${p}[${i}]`, s);
      if (r.diff) return r;
      worst = worse(worst, r);
    }
    return worst;
  }
  const s = scaleOf(Object.values(e));
  let worst = { ulp: 0 };
  const keys = new Set([...Object.keys(e), ...Object.keys(a)]);
  keys.delete('$class');
  for (const k of keys) {
    const r = compare(e[k], a[k], `${p}.${k}`, s);
    if (r.diff) return r;
    worst = worse(worst, r);
  }
  return worst;
}

const stats = new Map();
// Whether a recorded value holds a null anywhere (the recorder tags are objects, not null)
// (or an undefined, the tag {"$u":1}: a missing value written as undefined in an array of numbers or in place of a
// value, which the C++ cannot hold either; the user passes NaN. User's decision of 2026-12-15)
const hasNull = (v) => v === null || (typeof v === 'object' && ('$u' in v || Object.values(v).some(hasNull)));
const totals = { exact: 0, close: 0, mismatch: 0, unsupported: 0, crash: 0, skip: 0, closeScale: 0 };
// the messages of rStats.js's checks that an argument is the very object a fit returned (a WeakMap / Symbol registry)
const identityError = /\(not a copy of one\)|must be (a|the) (fit|result) returned by|was not (made|created) by|needs a fit from|requires a \w+ returned by|must be a formula fit of/;
// the messages of the checks for a state kept with a fit (attachState) that the trace cannot hold: mle keeps the
// objective function itself, which is not data
const stateError = /^mle(Profile|Confint): not an mle fit$/;
// the TypeErrors of the harness's argument decoding (replay.hpp): an argument outside the C++ signature (a string
// where the TS type is number, ...). Skipped only when the JS threw a TypeError too: the test checks the JS's run-time
// type check, which the C++ types make unnecessary. (When the JS returned a value, or threw something else, the
// call stays a mismatch: the trace may be right and the C++ signature or the decoding wrong.)
const decodeError = /^replay: /;
// (a required field the input leaves out, `stl(x, { frequency: 4 })` without sWindow: a test of the JS's run-time
// check of a call its types reject. A C++ struct cannot leave a required field out; the replay stops at decoding.
// Skipped whatever error the JS threw (agreed 2026-12-11); a call the JS answered stays a mismatch.)
const missingField = /^replay: missing required field/;
// (the error of a stub that rStats.js's tests put in place of Float64Array, issue219 / issue232: "any Float64Array
// beyond a million entries throws, so the original calls fail quickly". The calls recorded meanwhile ran against the
// stub, not the library: skipped, and left out of the timing, since the C++ does the whole computation.)
const stubError = /^Float64Array of \d+ entries$/;

function statsOf(id) {
  const exp = fs.readFileSync(path.join(traces, `${id}.jsonl`), 'utf8').split('\n').filter(Boolean);
  const outFile = path.join(outDir, `${id}.jsonl`);
  const act = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').split('\n').filter(Boolean) : [];
  const s = { exact: 0, close: 0, mismatch: 0, unsupported: 0, crash: 0, skip: 0, closeScale: 0, maxUlp: 0, maxScaleRel: 0, example: undefined, calls: 0, cppMs: 0, jsMs: 0, timed: 0, worstMs: 0, worstArgs: undefined };
  exp.forEach((line, i) => {
    const e = JSON.parse(line);
    const a = act[i] ? JSON.parse(act[i]) : { crash: 'no output (the harness stopped)' };
    s.calls++;
    const stubbed = !!e.throw && stubError.test(e.throw.message);
    if (typeof a.ms === 'number' && !stubbed) {
      s.cppMs += a.ms;
      if (a.ms > s.worstMs) {
        s.worstMs = a.ms;
        s.worstArgs = JSON.stringify(e.args).slice(0, 80);
      }
      if (typeof e.ms === 'number') {
        s.jsMs += e.ms;
        s.timed++;
      }
    }
    let status;
    let note;
    if (a.skip) {
      status = 'skip';
      note = a.skip;
    }
    else if (stubbed) {
      status = 'skip';
      note = `recorded against a test's stub: ${e.throw.message}`;
    } else if (a.unsupported) {
      status = 'unsupported';
      note = a.unsupported;
    } else if (a.crash && e.throw && /^\[json\.exception\./.test(a.crash)) {
      // (an argument of another JSON type than its C++ type, a number for a string: the harness cannot decode the
      // call, where the JS throws at its own check of it)
      status = 'skip';
      note = `input outside the C++ signature: ${a.crash}`;
    } else if (a.crash) {
      status = 'crash';
      note = a.crash;
    } else if (!e.throw && a.throw && identityError.test(a.throw.message)) {
      // the function looks its argument up in a registry keyed by the object itself (a WeakMap of fits): a value
      // restored from JSON is not that object, so the call is not replayable
      status = 'skip';
      note = `needs object identity: ${a.throw.message}`;
    } else if (e.throw && a.throw && e.throw.message !== a.throw.message && identityError.test(a.throw.message)) {
      // (the JS threw too, but the C++ did not get as far as that check: its fit was a copy)
      status = 'skip';
      note = `needs object identity: ${a.throw.message}`;
    } else if (a.throw && stateError.test(a.throw.message) && e.throw?.message !== a.throw.message) {
      status = 'skip';
      note = `state not recordable: ${a.throw.message}`;
    } else if (e.throw && a.inputGap && !(a.throw && a.throw.name === e.throw.name && a.throw.message === e.throw.message)) {
      status = 'skip';
      note = `input outside the C++ signature: no required ${a.inputGap.join(', ')}`;
    } else if (e.throw && a.throw?.name === 'TypeError' && decodeError.test(a.throw.message)) {
      status = 'skip';
      note = `input outside the C++ signature: ${a.throw.message}`;
    } else if (e.throw?.name === 'RangeError' && /is null \(R's NA\)/.test(e.throw.message) && !(a.throw && a.throw.message === e.throw.message)) {
      // (a null passed for an argument or option whose type has none, R's NA: the JS refuses it, the C++ takes it for
      // left out, as its optionals do not tell null from undefined; the user avoids it by not passing null. User's
      // decision of 2026-12-15, KNOWN_DIFFERENCES)
      status = 'skip';
      note = `null as R's NA: ${e.throw.message}`;
    } else if (e.throw || a.throw) {
      const same = e.throw && a.throw && e.throw.name === a.throw.name && e.throw.message === a.throw.message;
      status = same ? 'exact' : 'mismatch';
      if (!same) note = `expected ${e.throw ? `${e.throw.name}: ${e.throw.message}` : 'a value'}, got ${a.throw ? `${a.throw.name}: ${a.throw.message}` : 'a value'}`;
    } else {
      const r = compare(e.ret, a.ret);
      if (r.diff !== undefined) {
        status = 'mismatch';
        note = `at ${r.diff || '(value)'}: expected ${JSON.stringify(r.e)?.slice(0, 80)}, got ${JSON.stringify(r.a)?.slice(0, 80)}`;
      } else if (r.ulp <= ulpTol && r.sc) {
        status = 'closeScale';
        if (r.sc.rel > s.maxScaleRel) s.maxScaleRel = r.sc.rel;
      } else if (r.ulp === 0) status = 'exact';
      else if (r.ulp <= ulpTol) status = 'close';
      else {
        status = 'mismatch';
        note = `at ${r.at || '(value)'}: ${r.ulp === Infinity ? 'not close' : `${r.ulp} ulps`}: expected ${JSON.stringify(r.e)}, got ${JSON.stringify(r.a)}`;
      }
      if (r.ulp !== undefined && r.ulp !== Infinity && r.ulp > s.maxUlp && status !== 'mismatch') s.maxUlp = r.ulp;
    }
    // (a null in the arguments where the C++ type has none, R's NA passed against the type: restored as left out
    // (nullLost), or not restorable at all. The C++ takes such a null for left out; the user avoids it by not passing
    // null. User's decision of 2026-12-15, KNOWN_DIFFERENCES)
    if (status === 'mismatch' && (a.nullLost || (a.throw && /^replay: (no union alternative matches|not a number)/.test(a.throw.message) && hasNull(e.args)))) {
      status = 'skip';
      note = `null as R's NA: a null argument the C++ type has no null for`;
    }
    s[status]++;
    if (note && !s.example && status !== 'skip') s.example = `${status}: ${note} (args ${JSON.stringify(e.args).slice(0, 100)})`;
  });
  return s;
}

// The last report (REPLAY_BASELINE, default the report this run will replace): per function the calls that passed
// (exact + close + close-scale) and those that did not. Each function replayed is compared with it as soon as its
// process ends: fewer passing calls is printed at once as "REGRESSION: ...", so that it can be looked at while the rest
// runs; more as "improved: ...".
const baselinePath = process.env.REPLAY_BASELINE ? path.resolve(process.env.REPLAY_BASELINE) : path.join(repo, reportPath);
const baseline = new Map();
if (fs.existsSync(baselinePath)) {
  for (const m of fs.readFileSync(baselinePath, 'utf8').matchAll(/^\| ([^|]+?) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \|/gm)) {
    baseline.set(m[1], { ok: +m[2] + +m[3] + +m[8], bad: +m[4] + +m[5] + +m[6] });
  }
}
const idOf = (out) => path.relative(outDir, out).replace(/\\/g, '/').replace(/\.jsonl$/, '');
function checkLive(out, timedOutNow) {
  const id = idOf(out);
  const b = baseline.get(id);
  if (!b) return;
  let s;
  try {
    s = statsOf(id);
  } catch {
    return;
  }
  const ok = s.exact + s.close + s.closeScale;
  if (ok < b.ok) console.log(`REGRESSION: ${id} ok ${b.ok} -> ${ok}${timedOutNow ? ' (timeout)' : ''}: ${(s.example ?? '').slice(0, 220)}`);
  else if (ok > b.ok) console.log(`improved: ${id} ok ${b.ok} -> ${ok}`);
}

// (per trace file: REPLAY_TIMEOUT_MS, or REPLAY_TIMEOUT_FACTOR (default 3) times the JS time of the whole file when that
// is longer: a file of 80 s of JS (ar, clmm) could not finish in a fixed 60 s, and its later calls were all crashes)
const timeoutMs = Number(process.env.REPLAY_TIMEOUT_MS ?? 60000);
const timeoutFactor = Number(process.env.REPLAY_TIMEOUT_FACTOR ?? 3);
const jsMsOf = (tr) => {
  let ms = 0;
  for (const m of fs.readFileSync(tr, 'utf8').matchAll(/"ms":([0-9.]+)}s*$/gm)) ms += Number(m[1]);
  return ms;
};
const jobs = Math.max(1, Number(process.env.REPLAY_JOBS ?? os.cpus().length - 1));
const buildJobs = Math.max(1, Number(process.env.REPLAY_BUILD_JOBS ?? 2));
const timedOut = new Set();
const failedGroups = [];
const queue = []; // [trace, out, size, exe]
let producersDone = false;
const enqueue = (ids, exeFor) => {
  for (const id of ids) {
    const tr = path.join(traces, `${id}.jsonl`);
    queue.push([tr, path.join(outDir, `${id}.jsonl`), fs.statSync(tr).size, exeFor]);
  }
  // (the functions that did not all pass last time first, where a regression or a fix shows; then the largest)
  const doubt = (q) => ((baseline.get(idOf(q[1]))?.bad ?? 1) > 0 ? 1 : 0);
  queue.sort((a, b) => doubt(b) - doubt(a) || b[2] - a[2]);
};
const runOne = ([tr, out, , exeFor]) =>
  new Promise((resolve) => {
    const child = spawn(exeFor, [...exeArgs, tr, out], { stdio: ['ignore', 'inherit', 'inherit'] });
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill();
    }, Math.max(timeoutMs, timeoutFactor * jsMsOf(tr)));
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (killed) {
        console.warn(`replay: timeout in ${path.relative(traces, tr)}`);
        timedOut.add(out);
      } else if (code !== 0) console.warn(`replay exited with ${code ?? signal} in ${path.relative(traces, tr)}`);
      checkLive(out, killed);
      resolve();
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      console.warn(`replay: could not start for ${path.relative(traces, tr)}: ${e.message}`);
      resolve();
    });
  });
// (a function the harness has no binding for, or whose group did not build: one line per call, so the report counts it)
const writeAll = (ids, line) => {
  for (const id of ids) {
    const n = fs.readFileSync(path.join(traces, `${id}.jsonl`), 'utf8').split('\n').filter(Boolean).length;
    fs.writeFileSync(path.join(outDir, `${id}.jsonl`), Array(n).fill(JSON.stringify(line)).join('\n') + (n ? '\n' : ''));
  }
};
const producers = (async () => {
  if (single) {
    enqueue(files, exe);
    return;
  }
  const groups = planGroups(loadModules());
  const byGroup = new Map();
  const noGroup = [];
  for (const id of files) {
    const g = groupOf(groups, id);
    if (!g) noGroup.push(id);
    else (byGroup.get(g) ?? byGroup.set(g, []).get(g)).push(id);
  }
  writeAll(noGroup, { skip: 'no binding' });
  // (the groups with the most calls first, so that the replay queue fills early)
  const plan = [...byGroup].sort((a, b) => b[1].length - a[1].length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(buildJobs, plan.length) }, async () => {
    while (next < plan.length) {
      const [g, ids] = plan[next++];
      const exeG = groupExe(g.name);
      if (build && needsBuild(g)) {
        const t0 = Date.now();
        console.log(`group ${g.name}: building (${g.closure.length} modules, ${ids.length} functions)`);
        const code = await buildGroup(g, { log: path.join(repo, 'build', `build-${g.name}.log`) });
        if (code !== 0) {
          console.warn(`group ${g.name}: build FAILED (exit ${code}, see build/build-${g.name}.log)`);
          failedGroups.push(g.name);
          writeAll(ids, { crash: `group ${g.name} did not build` });
          continue;
        }
        console.log(`group ${g.name}: built in ${Math.round((Date.now() - t0) / 1000)} s`);
      } else if (!fs.existsSync(exeG)) {
        console.warn(`group ${g.name}: no executable (${path.relative(repo, exeG)}); build it first`);
        failedGroups.push(g.name);
        writeAll(ids, { crash: `group ${g.name} has no executable` });
        continue;
      }
      enqueue(ids, exeG);
    }
  }));
})();
const consumers = Promise.all(Array.from({ length: jobs }, async () => {
  for (;;) {
    const item = queue.shift();
    if (item) await runOne(item);
    else if (producersDone) break;
    else await new Promise((r) => setTimeout(r, 200));
  }
}));
await producers;
producersDone = true;
await consumers;

// Time: per function the sum of the C++ call times (ms), and of the JS times of the same calls when the trace has them
// (traces recorded before "ms" was added have none). A function that is much slower than the JS is a defect to fix
// too, not only a wrong result (see "Slow functions" in the report).
const timedOutIds = new Set([...timedOut].map((o) => path.relative(outDir, o).replace(/\\/g, '/').replace(/\.jsonl$/, '')));
const slowRatio = Number(process.env.REPLAY_SLOW_RATIO ?? 5);
const slowMs = Number(process.env.REPLAY_SLOW_MS ?? 1000);
const allIds = walk(traces).map((f) => path.relative(traces, f).replace(/\\/g, '/').replace(/\.jsonl$/, ''));
const reported = allIds.filter((id) => files.includes(id) || fs.existsSync(path.join(outDir, `${id}.jsonl`)));
const notReplayed = allIds.length - reported.length;
for (const id of reported) {
  const s = statsOf(id);
  stats.set(id, s);
  for (const k of Object.keys(totals)) totals[k] += s[k];
}

const total = Object.values(totals).reduce((a, b) => a + b, 0);
let md = '# Replay report\n\nGenerated by `node tools/replay/run.mjs`: the recorded calls of rStats.js (traces/) replayed against the converted C++.\n\n';
md += `Calls: ${total} — exact ${totals.exact}, close (≤ ${ulpTol} ulps) ${totals.close}, close-scale (≤ ${scaleTol} × the largest sibling) ${totals.closeScale}, mismatch ${totals.mismatch}, unsupported ${totals.unsupported}, crash ${totals.crash}, skip ${totals.skip}${notReplayed ? ` (${notReplayed} function(s) not replayed yet)` : ''}\n\n`;
md += '| Function | Exact | Close | Mismatch | Unsupported | Crash | Skip | Close (scale) | Max ulps (passing) | Max rel. to scale |\n|---|---|---|---|---|---|---|---|---|---|\n';
for (const [id, s] of [...stats.entries()].sort()) md += `| ${id} | ${s.exact} | ${s.close} | ${s.mismatch} | ${s.unsupported} | ${s.crash} | ${s.skip} | ${s.closeScale} | ${s.maxUlp} | ${s.maxScaleRel ? s.maxScaleRel.toExponential(1) : 0} |\n`;
const problems = [...stats.entries()].filter(([, s]) => s.example);
if (problems.length) {
  md += '\n## First problem per function\n\n';
  for (const [id, s] of problems) md += `- **${id}** — ${s.example.replace(/\|/g, '\\|')}\n`;
}
// Slow functions: the C++ took REPLAY_SLOW_RATIO (default 5) times the JS for the same calls (when the trace has
// times), or a single call took REPLAY_SLOW_MS (default 1000 ms) or more, or the process was killed (timeout).
const slow = [...stats.entries()]
  .map(([id, s]) => {
    const ratio = s.timed && s.jsMs > 0 ? s.cppMs / s.jsMs : undefined;
    const why = [];
    if (timedOutIds.has(id)) why.push('timeout');
    if (ratio !== undefined && ratio >= slowRatio && s.cppMs >= 100) why.push(`${ratio.toFixed(1)}x JS`);
    // (an absolute time only where the trace has no JS time to compare with: a call the JS takes 17 s over is not slow
    // for taking 17 s here)
    if (s.worstMs >= slowMs && !s.timed) why.push(`${Math.round(s.worstMs)} ms in one call`);
    return { id, s, ratio, why };
  })
  .filter((x) => x.why.length)
  .sort((a, b) => b.s.cppMs - a.s.cppMs);
if (slow.length) {
  md += `\n## Slow functions\n\nC++ time ≥ ${slowRatio}x the JS time of the same calls, a single call ≥ ${slowMs} ms, or a timeout (REPLAY_SLOW_RATIO, REPLAY_SLOW_MS). Times are wall-clock ms; the JS time is of the recorded run (vitest, JIT warm-up included).\n\n`;
  md += '| Function | Calls | C++ ms | JS ms | Ratio | Worst call ms | Why | Worst args |\n|---|---|---|---|---|---|---|---|\n';
  for (const { id, s, ratio, why } of slow) {
    md += `| ${id} | ${s.calls} | ${Math.round(s.cppMs)} | ${s.timed ? Math.round(s.jsMs) : '-'} | ${ratio === undefined ? '-' : ratio.toFixed(1)} | ${Math.round(s.worstMs)} | ${why.join(', ')} | ${(s.worstArgs ?? '').replace(/\|/g, '\\|')} |\n`;
  }
}
const timedTotal = [...stats.values()].reduce((a, s) => ({ cpp: a.cpp + s.cppMs, js: a.js + (s.timed ? s.jsMs : 0), n: a.n + s.timed }), { cpp: 0, js: 0, n: 0 });
md += `\nTotal C++ time ${Math.round(timedTotal.cpp)} ms${timedTotal.n ? `; JS time of the ${timedTotal.n} calls with a recorded time ${Math.round(timedTotal.js)} ms` : ''}.\n`;
fs.writeFileSync(path.join(repo, reportPath), md);
console.log(`replay: ${total} call(s): exact ${totals.exact}, close ${totals.close}, close-scale ${totals.closeScale}, mismatch ${totals.mismatch}, unsupported ${totals.unsupported}, crash ${totals.crash}, skip ${totals.skip}${notReplayed ? ` (${notReplayed} function(s) not replayed yet)` : ""}`);
if (slow.length) console.log(`slow: ${slow.length} function(s): ${slow.slice(0, 8).map((x) => `${x.id.split('/').pop()} (${x.why[0]})`).join(', ')}${slow.length > 8 ? ', …' : ''}`);
if (failedGroups.length) console.warn(`groups that did not build: ${failedGroups.join(', ')}`);
console.log(`report: ${reportPath}`);
