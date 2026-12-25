#!/usr/bin/env node
// Re-times functions alone, C++ and JS, for the speed criterion (HANDOFF.md, criterion (3)). The times of a whole
// replay are taken under load (several replays in parallel and the group builds beside them), and the JS times of the
// traces under vitest's own load: a function that looks slower there is timed again here, one process at a time, the
// C++ with its group's replay executable and the JS with jstime.mjs over the same calls.
//
//   node tools/replay/retime.mjs [replay output dir] [--ids id ... | --all] [--min-js MS] [--out NAME]
//
// Without --ids, the functions slower than the JS in the output dir (build/replay-out-arm64 by default, as speed.mjs
// counts them); with --all, every function with --min-js ms of JS there. Run with the same REPLAY_TAG as the replay (arm64) so that the group executables are those it built.
// Writes build/retime/<NAME or tag>.tsv (id, calls, C++ ms, JS ms, ratio) and prints the table, slowest first.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { groupExe, groupOf, loadModules, planGroups } from './groups.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
let outDir = path.join(repo, 'build/replay-out-arm64');
let ids = null;
let minJs = 5;
let all = false;
let outName = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--ids') {
    ids = [];
    while (args[i + 1] && !args[i + 1].startsWith('--')) ids.push(args[++i]);
  } else if (args[i] === '--min-js') minJs = Number(args[++i]);
  else if (args[i] === '--all') all = true;
  else if (args[i] === '--out') outName = args[++i];
  else outDir = path.resolve(args[i]);
}
const traces = path.join(repo, 'traces');
const work = path.join(repo, 'build/retime');
fs.mkdirSync(work, { recursive: true });
const readLines = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean);
// (a call recorded against a test's stub of Float64Array: run.mjs's stubError, left out as speed.mjs does)
const stubbed = (e) => e.throw && /^Float64Array of \d+ entries$/.test(e.throw.message ?? '');

// The functions slower than the JS in the replay output (speed.mjs's rule)
if (!ids) {
  ids = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.jsonl') ? [path.join(d, e.name)] : []));
  for (const f of walk(traces)) {
    const id = path.relative(traces, f).replace(/\\/g, '/').replace(/\.jsonl$/, '');
    const o = path.join(outDir, `${id}.jsonl`);
    if (!fs.existsSync(o)) continue;
    const E = readLines(f).map((l) => JSON.parse(l));
    const A = readLines(o).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
    let cpp = 0, js = 0;
    E.forEach((e, i) => {
      const a = A[i];
      if (!a || typeof a.ms !== 'number' || typeof e.ms !== 'number' || a.crash || stubbed(e)) return;
      cpp += a.ms;
      js += e.ms;
    });
    if (js >= minJs && (all || cpp > js)) ids.push(id);
  }
}

const groups = planGroups(loadModules());
const rows = [];
for (const id of ids) {
  const g = groupOf(groups, id);
  const exe = g && groupExe(g.name);
  if (!exe || !fs.existsSync(exe)) {
    console.error(`${id}: no replay executable (${exe ?? 'no group'})`);
    continue;
  }
  const mod = id.slice(0, id.lastIndexOf('/'));
  const fn = id.slice(id.lastIndexOf('/') + 1);
  // the calls both sides time: the trace without the stubbed calls
  const calls = readLines(path.join(traces, `${id}.jsonl`)).filter((l) => !stubbed(JSON.parse(l)));
  const tr = path.join(work, `${id.replace(/\//g, '_')}.jsonl`);
  fs.writeFileSync(tr, calls.join('\n') + '\n');
  const out = path.join(work, `${id.replace(/\//g, '_')}.out.jsonl`);
  const c = spawnSync(exe, [tr, out], { stdio: ['ignore', 'ignore', 'ignore'] });
  if (c.status !== 0 || !fs.existsSync(out)) {
    console.error(`${id}: C++ replay failed (${c.status})`);
    continue;
  }
  const A = readLines(out).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  const j = spawnSync(process.execPath, [path.join(repo, 'tools/replay/jstime.mjs'), mod, fn, tr], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (j.status !== 0) {
    console.error(`${id}: JS timing failed: ${(j.stderr ?? '').trim().split('\n').at(-1)}`);
    continue;
  }
  const J = [];
  for (const l of j.stdout.split('\n')) {
    const m = l.match(/^(\d+)\t([\d.]+) ms/);
    if (m) J[Number(m[1]) - 1] = Number(m[2]);
  }
  let cpp = 0, js = 0, n = 0;
  A.forEach((a, i) => {
    if (typeof a.ms !== 'number' || a.crash || typeof J[i] !== 'number') return;
    cpp += a.ms;
    js += J[i];
    n++;
  });
  const row = { id, n, cpp, js, ratio: js > 0 ? cpp / js : Infinity };
  rows.push(row);
  console.log(`${row.ratio.toFixed(2)}x\t${Math.round(js)} ms JS\t${Math.round(cpp)} ms C++\t${n} calls\t${id}`);
}
rows.sort((a, b) => b.ratio - a.ratio);
const tag = outName ?? (process.env.REPLAY_TAG || 'default');
fs.writeFileSync(path.join(work, `${tag}.tsv`), ['id\tcalls\tcpp_ms\tjs_ms\tratio', ...rows.map((r) => `${r.id}\t${r.n}\t${r.cpp.toFixed(1)}\t${r.js.toFixed(1)}\t${r.ratio.toFixed(3)}`)].join('\n') + '\n');
const slower = rows.filter((r) => r.ratio > 1);
console.log(`\n${rows.length} function(s) re-timed alone: ${slower.length} slower than the JS`);
for (const r of slower) console.log(`${r.ratio.toFixed(2)}x\t${Math.round(r.js)} ms JS\t${Math.round(r.cpp)} ms C++\t${r.id}`);
