#!/usr/bin/env node
// Replays the recorded calls of the public functions through the Python package and compares them with the records:
// tools/replay/run.mjs with tools/python/replay.py in place of the C++ harness.
//
//   node tools/python/check.mjs [module-or-function-prefix ...]     -> build/REPLAY_REPORT-python.md
//
// PYTHON names the interpreter (default: build/python/venv), PYRSTATS_SRC a folder with another build of the package and
// REPLAY_TAG the name of its output and report (default: python).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const names = JSON.parse(fs.readFileSync(path.join(repo, 'build/python/names.json'), 'utf8'));
const wanted = process.argv.slice(2);
const tag = process.env.REPLAY_TAG ?? 'python';
// (the recorded functions among the public ones of this build)
const ids = Object.keys(names).filter((id) => fs.existsSync(path.join(repo, 'traces', `${id}.jsonl`)) && (!wanted.length || wanted.some((w) => id.startsWith(w))));
// (run.mjs reports every function that has an output: those of an earlier version are not to be among them)
if (!wanted.length) fs.rmSync(path.join(repo, `build/replay-out-${tag}`), { recursive: true, force: true });
const r = spawnSync(process.execPath, [path.join(repo, 'tools/replay/run.mjs'), '--no-build', '--single', ...ids.map((id) => `=${id}`)], {
  stdio: 'inherit',
  env: {
    REPLAY_JOBS: '8',
    ...process.env,
    REPLAY_TAG: tag,
    REPLAY_EXE: process.env.PYTHON ?? path.join(repo, 'build/python/venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
    REPLAY_EXE_ARGS: JSON.stringify([path.join(repo, 'tools/python/replay.py')]),
  },
});
process.exit(r.status ?? 1);
