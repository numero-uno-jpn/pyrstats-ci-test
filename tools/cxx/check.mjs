#!/usr/bin/env node
// Replays the recorded calls through the C interface and compares them with the records (tools/replay/run.mjs), as
// tools/python/check.mjs does for the Python package (tools/cxx/build.mjs first). RSTATS_DIST: the folder of a library
// that was built elsewhere; CXX and CXX_TARGET as in tools/build.mjs.
//
//   node tools/cxx/check.mjs [module-or-function-prefix ...]   -> build/REPLAY_REPORT-cxx.md, build/cxx/typed.txt
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const windows = process.platform === 'win32';
const triple = process.env.CXX_TARGET ?? (windows ? 'x86_64-pc-windows-msvc' : '');
const out = path.join(repo, 'build/cxx');
const dist = path.resolve(process.env.RSTATS_DIST ?? path.join(out, 'dist'));
// (a copy without rStats.js brings them)
const made = path.join(repo, 'cxx/generated');
fs.mkdirSync(path.join(out, 'obj'), { recursive: true });
fs.mkdirSync(path.join(out, 'bin'), { recursive: true });
if (fs.existsSync(made)) for (const f of ['names.json', '_typed.cpp']) fs.copyFileSync(path.join(made, f), path.join(out, f));
const wanted = process.argv.slice(2);
const names = JSON.parse(fs.readFileSync(path.join(out, 'names.json'), 'utf8'));
const ids = Object.keys(names).filter((id) => fs.existsSync(path.join(repo, 'traces', `${id}.jsonl`)) && (!wanted.length || wanted.some((w) => id.startsWith(w))));
const typed = path.join(out, 'typed');
fs.rmSync(typed, { recursive: true, force: true });
fs.mkdirSync(typed, { recursive: true });
// (run.mjs reports every function that has an output)
if (!wanted.length) fs.rmSync(path.join(repo, 'build/replay-out-cxx'), { recursive: true, force: true });

const cxx = process.env.CXX ?? (windows ? 'C:/Program Files/LLVM/bin/clang++.exe' : 'c++');
const target = [...(triple ? [`--target=${triple}`] : []), ...(windows ? ['-fms-runtime-lib=dll'] : [])];
const run = (args) => {
  const r = spawnSync(cxx, [...target, ...args], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
const core = path.join(dist, 'include/rstats/core.hpp');
const objs = await Promise.all([[path.join(repo, 'cxx/tests/replay.cpp'), '-O2'], [path.join(out, '_typed.cpp'), '-O0']].map(async ([src, level]) => {
  const obj = path.join(out, 'obj', `${path.basename(src, '.cpp')}.obj`);
  const time = fs.existsSync(obj) ? fs.statSync(obj).mtimeMs : 0;
  if ([src, core].some((f) => fs.statSync(f).mtimeMs > time)) {
    const code = await new Promise((done) => spawn(cxx, [...target, '-std=c++20', level, `-I${dist}/include`, `-I${repo}/third_party`, '-c', src, '-o', obj], { stdio: 'inherit' }).on('exit', done));
    if (code !== 0) process.exit(1);
  }
  return obj;
}));
const exe = path.join(out, `bin/replay${windows ? '.exe' : ''}`);
run([...objs, ...(windows ? ['-Xlinker', '-nodefaultlib:libcmt', path.join(dist, 'lib/rstats.lib')] : [`-L${dist}/lib`, '-lrstats', `-Wl,-rpath,${dist}/lib`]), '-o', exe]);

const r = spawnSync(process.execPath, [path.join(repo, 'tools/replay/run.mjs'), '--no-build', '--single', ...ids.map((id) => `=${id}`)], {
  stdio: 'inherit',
  env: { REPLAY_JOBS: '8', ...process.env, PATH: `${path.join(dist, 'bin')}${path.delimiter}${process.env.PATH}`, REPLAY_TAG: 'cxx', REPLAY_EXE: exe, RSTATS_NAMES: path.join(out, 'names.json'), RSTATS_TYPED: typed },
});
const errors = fs.readdirSync(typed).flatMap((f) => fs.readFileSync(path.join(typed, f), 'utf8').trim().split('\n').map((l) => `${f.slice(0, -4)}: ${l}`));
fs.writeFileSync(path.join(out, 'typed.txt'), errors.join('\n'));
console.log(`results that do not have their declared types: ${errors.length} (build/cxx/typed.txt)`);
process.exit(r.status ?? 1);
