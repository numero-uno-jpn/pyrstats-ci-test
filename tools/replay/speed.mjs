#!/usr/bin/env node
// The speed of the C++ against the JS per function: the ratio of their times over the calls both timed, and the
// distribution of the ratios. The completion criterion (HANDOFF.md) is that no function is slower than the JS.
//
//   node tools/replay/speed.mjs [replay output dir] [--top N] [--min-js MS]
//
// The output dir is build/replay-out (default) or build/replay-out-arm64 (REPLAY_TAG=arm64). Functions whose recorded
// JS time is under --min-js ms (default 5) in total are left out (timer noise). Crashed calls are left out.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
let outDir = path.join(repo, 'build/replay-out');
let top = 30;
let minJs = 5;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--top') top = Number(args[++i]);
  else if (args[i] === '--min-js') minJs = Number(args[++i]);
  else outDir = path.resolve(args[i]);
}
const traces = path.join(repo, 'traces');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.jsonl') ? [path.join(d, e.name)] : []));
const rows = [];
for (const f of walk(traces)) {
  const id = path.relative(traces, f).replace(/\\/g, '/').replace(/\.jsonl$/, '');
  const o = path.join(outDir, `${id}.jsonl`);
  if (!fs.existsSync(o)) continue;
  const E = fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const A = fs.readFileSync(o, 'utf8').trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  let cpp = 0, js = 0, worst = -1, worstRatio = 0;
  E.forEach((e, i) => {
    const a = A[i];
    if (!a || typeof a.ms !== 'number' || typeof e.ms !== 'number' || a.crash) return;
    // (a call recorded against a test's stub of Float64Array: run.mjs's stubError)
    if (e.throw && /^Float64Array of \d+ entries$/.test(e.throw.message)) return;
    cpp += a.ms;
    js += e.ms;
    if (e.ms > 1 && a.ms / e.ms > worstRatio) {
      worstRatio = a.ms / e.ms;
      worst = i;
    }
  });
  if (js < minJs) continue;
  rows.push({ id, ratio: cpp / js, js, cpp, worst, worstRatio });
}
const count = (lo, hi) => rows.filter((r) => r.ratio > lo && r.ratio <= hi).length;
const sorted = [...rows].sort((a, b) => a.ratio - b.ratio);
const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
console.log(`${rows.length} function(s) with >= ${minJs} ms of JS: C++ faster or equal ${count(0, 1)}, 1-2x slower ${count(1, 2)}, 2-5x ${count(2, 5)}, over 5x ${count(5, Infinity)}`);
console.log(`median ratio ${sorted[Math.floor(sorted.length / 2)]?.ratio.toFixed(2)}, total C++ ${Math.round(sum('cpp'))} ms, JS ${Math.round(sum('js'))} ms`);
console.log(`\nslower than the JS, by the time lost (C++ ms - JS ms):`);
for (const r of rows.filter((x) => x.ratio > 1).sort((a, b) => b.cpp - b.js - (a.cpp - a.js)).slice(0, top)) {
  console.log(`${r.ratio.toFixed(2)}x\t${Math.round(r.js)} ms JS\t${Math.round(r.cpp)} ms C++\t${r.id}\t(worst call #${r.worst}: ${r.worstRatio.toFixed(1)}x)`);
}
