#!/usr/bin/env node
// Makes the PGO profile build/pgo/rstats.profdata that tools/build.mjs then uses for every build.
//
//   node tools/replay/pgo.mjs     (with the CXX_TARGET of the build to train, e.g. aarch64-pc-windows-msvc)
//
// The groups build instrumented (PGO=gen, executables tagged pgogen beside the others), the traces replay on them
// (run.mjs: the report goes to build/REPLAY_REPORT-pgogen.md and is of no interest), and the raw profiles (one per
// executable, merged as they are written: %m) merge into the profile. The training set is the traces, the same calls
// the replay times: the speeds the report gives are those of the functions as the tests call them.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = path.join(repo, 'build', 'pgo');
const raw = path.join(dir, 'raw');
fs.rmSync(raw, { recursive: true, force: true });
fs.mkdirSync(raw, { recursive: true });

const env = { ...process.env, PGO: 'gen', REPLAY_TAG: 'pgogen', LLVM_PROFILE_FILE: path.join(raw, 'replay-%m.profraw') };
const r = spawnSync(process.execPath, [path.join(repo, 'tools/replay/run.mjs'), ...process.argv.slice(2)], { stdio: 'inherit', env });
if (r.status !== 0) console.warn(`pgo: run.mjs exited with ${r.status} (the profiles written so far are merged)`);

const files = fs.readdirSync(raw).filter((f) => f.endsWith('.profraw')).map((f) => path.join(raw, f));
if (!files.length) {
  console.error('pgo: no raw profile written');
  process.exit(1);
}
const cxx = process.env.CXX || (process.platform === 'win32' ? 'C:/Program Files/LLVM/bin/clang++.exe' : 'clang++');
const profdata = path.join(path.dirname(cxx), `llvm-profdata${process.platform === 'win32' ? '.exe' : ''}`);
const m = spawnSync(fs.existsSync(profdata) ? profdata : 'llvm-profdata', ['merge', '-o', path.join(dir, 'rstats.profdata'), ...files], { stdio: 'inherit' });
if (m.status !== 0) process.exit(m.status ?? 1);
console.log(`pgo: ${path.relative(repo, path.join(dir, 'rstats.profdata'))} from ${files.length} raw profile(s)`);
