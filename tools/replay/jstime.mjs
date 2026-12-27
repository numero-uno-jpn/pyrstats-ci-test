#!/usr/bin/env node
// Times the JS of recorded calls, for the slow-function comparison when a trace has no "ms".
//
//   node tools/replay/jstime.mjs <dist module> <function> <trace.jsonl> [--max N] [--repeat R]
//
// e.g. node tools/replay/jstime.mjs htest pmaxAbsExceed traces/htest/timeROC/pmaxAbsExceed.jsonl
// Loads rStats.js/dist/<dist module>.js (the built bundle of the area; the function must be exported from it), decodes
// the arguments of each trace line (the recorder's tags) and prints per call the JS wall time in ms, then the total.
// --repeat R times each call R times and reports the fastest (JIT warm-up excluded); --max N stops after N lines.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [mod, fn, trace, ...rest] = process.argv.slice(2);
if (!mod || !fn || !trace) {
  console.error('usage: jstime.mjs <dist module> <function> <trace.jsonl> [--max N] [--repeat R]');
  process.exit(2);
}
let max = Infinity;
let repeat = 1;
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--max') max = Number(rest[++i]);
  else if (rest[i] === '--repeat') repeat = Number(rest[++i]);
}

function decode(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(decode);
  if ('$n' in v) return v.$n === 'NaN' ? NaN : v.$n === 'Infinity' ? Infinity : v.$n === '-Infinity' ? -Infinity : -0;
  if ('$u' in v) return undefined;
  if ('$big' in v) return BigInt(v.$big);
  if ('$f64' in v) return Float64Array.from(v.$f64.map(decode));
  if ('$ta' in v) return globalThis[v.$ta].from(v.v.map(decode));
  if ('$map' in v) return new Map(v.$map.map(([k, x]) => [decode(k), decode(x)]));
  if ('$set' in v) return new Set(v.$set.map(decode));
  const out = {};
  for (const [k, x] of Object.entries(v)) if (k !== '$class') out[k] = decode(x);
  return out;
}

// <dist module> is a bundle of rStats.js/dist (htest, distributions, ...), or, with a slash, a source module
// (htest/timeROC) that is bundled here with rStats.js's esbuild (for a function the bundles do not export)
let file = path.join(repo, '../rStats.js/dist', `${mod}.js`);
if (mod.includes('/')) {
  const { spawnSync } = await import('node:child_process');
  const rs = path.join(repo, '../rStats.js');
  file = path.join(repo, 'build/jstime', `${mod.replace(/\//g, '_')}.mjs`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const esbuild = path.join(rs, 'node_modules/.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
  const r = spawnSync(esbuild, [path.join(rs, 'src', `${mod}.ts`), '--bundle', '--format=esm', '--platform=node', `--outfile=${file}`], { stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const m = await import(file.replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:'));
const f = m[fn];
if (typeof f !== 'function') {
  console.error(`${fn} is not exported from dist/${mod}.js (exports: ${Object.keys(m).filter((k) => k.toLowerCase().includes(fn.slice(0, 4).toLowerCase())).join(', ') || 'none alike'})`);
  process.exit(1);
}
const lines = fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean);
let total = 0;
let n = 0;
for (const line of lines) {
  if (n >= max) break;
  const rec = JSON.parse(line);
  const args = decode(rec.args);
  let best = Infinity;
  let outcome = 'ok';
  for (let r = 0; r < repeat; r++) {
    const t0 = performance.now();
    try {
      f(...args);
    } catch (e) {
      outcome = `throw ${e.name}`;
    }
    best = Math.min(best, performance.now() - t0);
  }
  total += best;
  n++;
  console.log(`${n}\t${best.toFixed(2)} ms\t${outcome}\t${JSON.stringify(rec.args).slice(0, 60)}`);
}
console.log(`total ${total.toFixed(1)} ms over ${n} call(s)`);
