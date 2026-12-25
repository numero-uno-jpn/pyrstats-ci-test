#!/usr/bin/env node
// Groups the problems of port/REPLAY_REPORT.md by their cause, weighted by the number of calls they account for.
//
//   node tools/replay/classify.mjs [--top N] [--kind mismatch|unsupported|crash] [path/to/REPLAY_REPORT.md]
//
// The report gives one example problem per function ("First problem per function"); the example's message, with the
// numbers normalized to N and the "expected ..., got" part reduced, is the cause, and the function's count of calls
// with that status is its weight. The causes that account for the most calls come first, each with the functions
// (and their counts) it covers. A cause that is a converter or runtime bug typically covers many functions; one that
// covers a single function is that function's own.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
let top = 40;
let kindFilter;
let file;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--top') top = Number(args[++i]);
  else if (args[i] === '--kind') kindFilter = args[++i];
  else file = args[i];
}
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const text = fs.readFileSync(file ?? path.join(repo, 'port/REPLAY_REPORT.md'), 'utf8');

// the table: function -> counts
const counts = new Map();
for (const m of text.matchAll(/^\| ([^|]+?) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \|/gm)) {
  counts.set(m[1], { exact: +m[2], close: +m[3], mismatch: +m[4], unsupported: +m[5], crash: +m[6], skip: +m[7] });
}

// the examples: one cause per function
const normalize = (msg) =>
  msg
    .replace(/expected .*?, got /, 'expected X, got ')
    .replace(/-?\d+(\.\d+)?(e[-+]?\d+)?/g, 'N')
    .slice(0, 160);
const groups = new Map();
for (const m of text.matchAll(/^- \*\*([^*]+)\*\* — (\w+): (.*?) \(args /gm)) {
  const [, fn, kind, msg] = m;
  if (kindFilter && kind !== kindFilter) continue;
  const n = counts.get(fn)?.[kind] ?? 0;
  const key = `${kind}: ${normalize(msg)}`;
  const g = groups.get(key) ?? { n: 0, fns: [] };
  g.n += n;
  g.fns.push(`${fn}(${n})`);
  groups.set(key, g);
}

const total = [...groups.values()].reduce((s, g) => s + g.n, 0);
console.log(`${groups.size} cause(s) over ${total} call(s)${kindFilter ? ` (${kindFilter})` : ''}\n`);
for (const [key, g] of [...groups.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, top)) {
  console.log(`${String(g.n).padStart(6)}  ${key}`);
  console.log(`        ${g.fns.slice(0, 8).join(' ')}${g.fns.length > 8 ? ` … (${g.fns.length} functions)` : ''}`);
}
