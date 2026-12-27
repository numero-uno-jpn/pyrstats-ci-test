#!/usr/bin/env node
// Builds the C and C++ library: a folder to install, build/cxx/dist (include, lib, bin, the CMake package).
//
//   node tools/cxx/build.mjs      (node tools/ts2cpp/convert.mjs --all first; no Python needed)
//
// The converted code is compiled in the parts of the Python package, with the same flags: on one machine the two share
// the objects (build/python). CXX_TARGET as in tools/build.mjs; PYTHON_JOBS parts compile at a time.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const target = process.env.CXX_TARGET ?? (windows ? 'x86_64-pc-windows-msvc' : '');
const arm = windows && target.startsWith('aarch64');
const out = path.join(root, 'build/cxx', arm ? 'win-arm64' : '');
const parts = path.join(root, 'build/python', arm ? 'win-arm64' : '');
const dist = path.join(out, 'dist');

const run = (script, args = [], env = {}) => {
  const r = spawnSync(process.execPath, [path.join(root, script), ...args], { stdio: 'inherit', env: { ...process.env, CXX_TARGET: target, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run('tools/python/build.mjs', ['--parts']);
// (a copy without rStats.js brings the generated files: tools/cxx/ci/stage.sh)
const made = path.join(root, 'cxx/generated');
if (fs.existsSync(made)) fs.cpSync(made, out, { recursive: true });
else run('tools/cxx/generate.mjs', ['--out', out]);

for (const d of ['bin', 'lib/cmake/rstats', 'include/rstats']) fs.mkdirSync(path.join(dist, d), { recursive: true });
for (const from of [path.join(root, 'cxx/include/rstats'), path.join(out, 'include/rstats')])
  if (fs.existsSync(from)) for (const f of fs.readdirSync(from)) fs.copyFileSync(path.join(from, f), path.join(dist, 'include/rstats', f));
const version = fs.readFileSync(path.join(out, 'VERSION'), 'utf8').trim();
for (const f of ['rstatsConfig.cmake', 'rstatsConfigVersion.cmake'])
  fs.writeFileSync(path.join(dist, 'lib/cmake/rstats', f), fs.readFileSync(path.join(root, 'cxx/cmake', f), 'utf8').replaceAll('@VERSION@', version));

const lib = path.join(dist, windows ? 'bin/rstats.dll' : mac ? 'lib/librstats.0.dylib' : 'lib/librstats.so.0');
run('tools/build.mjs', ['cxx'], {
  REPLAY_GROUP_DIR: parts, CXX_LIB_DIR: out, CXX_LIB_OUT: lib, CXX_IMPLIB: path.join(dist, 'lib/rstats.lib'), ...(mac ? { MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET ?? '14.0' } : {}),
});
if (!windows) {
  const link = path.join(dist, 'lib', mac ? 'librstats.dylib' : 'librstats.so');
  fs.rmSync(link, { force: true });
  fs.symlinkSync(path.basename(lib), link);
}
console.log(`${path.relative(root, lib)}: ${(fs.statSync(lib).size / 1e6).toFixed(1)} MB`);
