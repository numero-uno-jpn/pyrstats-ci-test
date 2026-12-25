#!/usr/bin/env node
// Compares the Python package with rStats.js where the recorded calls cannot (tools/python/check.mjs skips them): the
// functions that take the very object another one returned (lmer's fit, an emmGrid), those that draw random numbers and
// those that take a function. Both sides run the same chain from its start: the fit and then the functions of it, or
// setSeed and then the function.
//
//   node tools/python/chains.mjs [--fits N] [--calls N]      -> build/chains/<tag>.txt
//
// The arguments are those of the traces. PYTHON, PYRSTATS_SRC and REPLAY_TAG as in check.mjs. ../rStats.js needs its
// node_modules (esbuild).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const js = path.join(repo, '../rStats.js');
const dir = path.join(repo, 'build/chains');
const argv = process.argv.slice(2);
const option = (name, otherwise) => (argv.includes(name) ? Number(argv[argv.indexOf(name) + 1]) : otherwise);
const fits = option('--fits', 40);
const calls = option('--calls', 30);
const tag = process.env.REPLAY_TAG ?? 'python';
const python = process.env.PYTHON ?? path.join(repo, 'build/python/venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const names = JSON.parse(fs.readFileSync(path.join(repo, 'build/python/names.json'), 'utf8'));
fs.mkdirSync(dir, { recursive: true });

const trace = (id) => {
  const f = path.join(repo, 'traces', `${id}.jsonl`);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
// (n of xs, over their whole length)
const spread = (xs, n) => (xs.length <= n ? xs : Array.from({ length: n }, (_, i) => xs[Math.floor((i * xs.length) / n)]));
const plain = (v) => v === null || typeof v !== 'object' || (!('$fn' in v) && !('$class' in v) && !('$set' in v) && Object.values(v).every(plain));

// ---------------------------------------------------------------------------------------------------------------
// The chains: { seed } or { fit: { id, args } }, then calls [{ id, args, on? }]: the first argument, the fit or the result
// of the call number `on`, is not among args. { $cb: name } is a function of `callbacks`, here and in chains.py: of
// + - * / only, whose results are the same bits in both

const chains = [];
const ofFit = {
  'models/lmer/lmer': {
    'models/lmerTest/lmerSummary': [[], [{ ddf: 'Kenward-Roger' }]], 'models/lmerAnova/lmerAnova': [[], [{ type: 1 }], [{ type: 2 }], [{ ddf: 'Kenward-Roger' }]],
    'models/mixedPredict/lmerPredict': [[], [{ reForm: null }]], 'models/lmerStep/ranova': [[], [{ reduceTerms: false }]], 'models/lmerStep/lsMeans': [[], [{ pairwise: true }]],
    'models/lmerStep/lmerStep': [[], [{ reduceRandom: false }]], 'models/mixedConfint/confintLmer': [[{ method: 'Wald' }], [{}]],
    'models/mixedSimulate/simulateLmer': [[{ nsim: 2, seed: 7 }]], 'models/emmeans/jointTests': [[]],
  },
  'models/glmer/glmer': {
    'models/glmerSummary/glmerSummary': [[]], 'models/glmerAnova/glmerAnova': [[]], 'models/mixedPredict/glmerPredict': [[], [{ type: 'response' }], [{ reForm: null }]],
    'models/mixedConfint/confintGlmer': [[{ method: 'Wald' }], [{}]], 'models/mixedSimulate/simulateGlmer': [[{ nsim: 2, seed: 7 }]], 'models/emmeans/jointTests': [[]],
  },
};
for (const [fit, uses] of Object.entries(ofFit)) {
  for (const t of spread(trace(fit).filter((r) => 'ret' in r && r.args.every(plain) && JSON.stringify(r.args).length < 60000), fits)) {
    chains.push({ fit: { id: fit, args: t.args }, calls: Object.entries(uses).flatMap(([id, list]) => list.map((args) => ({ id, args }))) });
  }
}
// The functions of an emmGrid, on the means of a factor of each kind of model
const grid = 'models/emmeans/emmeans';
for (const fit of ['models/lm/lm', 'models/glm/glm', 'models/lmer/lmer', 'models/glmer/glmer']) {
  const withFactor = trace(fit).filter((r) => 'ret' in r && r.args.every(plain) && typeof r.args[0] === 'string' && JSON.stringify(r.args).length < 60000).flatMap((r) => {
    const fixed = r.args[0].slice(r.args[0].indexOf('~') + 1).replace(/\([^()]*\|[^()]*\)/g, '');
    const factor = Object.entries(r.args[1] ?? {}).find(([k, v]) => Array.isArray(v) && typeof v[0] === 'string' && new Set(v).size > 1 && new RegExp(`(^|[^\\w.])${k.replace(/\W/g, '.')}($|[^\\w.])`).test(fixed));
    return factor ? [{ args: r.args, factor: factor[0], levels: new Set(factor[1]).size }] : [];
  });
  for (const { args, factor, levels } of spread(withFactor, fits)) {
    chains.push({
      fit: { id: fit, args },
      calls: [
        { id: grid, args: [[factor]] },
        { id: 'models/emmeans/emmSummary', args: [], on: 0 }, { id: 'models/emmeans/emmSummary', args: [{ infer: [true, true], type: 'response' }], on: 0 },
        { id: 'models/emmeans/emmConfint', args: [{ level: 0.9 }], on: 0 }, { id: 'models/emmeans/emmTest', args: [{ null: 0.5 }], on: 0 }, { id: 'models/emmeans/emmTest', args: [{ joint: true }], on: 0 },
        { id: 'models/emmeans/regrid', args: [], on: 0 }, { id: 'models/emmeans/emmSummary', args: [], on: 6 },
        { id: 'models/emmeans/contrast', args: [], on: 0 }, { id: 'models/emmeans/contrast', args: [{ mine: Array.from({ length: levels }, (_, i) => (i === 0 ? 1 : i === 1 ? -1 : 0)) }], on: 0 },
        { id: 'models/emmeans/contrast', args: ['poly'], on: 0 }, { id: 'models/emmeans/pairs', args: [], on: 0 }, { id: 'models/emmeans/emmSummary', args: [], on: 11 },
        { id: 'models/emmeans/emmConfint', args: [{ adjust: 'bonferroni' }], on: 11 }, { id: 'plot/emmeans/emmPlotData', args: [], on: 0 },
        { id: 'models/emmeans/emmeans', args: [`pairwise ~ ${factor}`] },
        ...(fit === 'models/lmer/lmer' ? [{ id: 'models/emmeans/emmeans', args: [[factor], { lmerDf: 'satterthwaite' }] }, { id: 'models/emmeans/emmSummary', args: [], on: 16 }] : []),
      ],
    });
  }
}
// (more functions of an lmer or glmer fit: a contrast of the first two coefficients, the parametric bootstrap)
for (const t of spread(trace('models/lmer/lmer').filter((r) => 'ret' in r && r.args.every(plain) && r.ret?.fixef?.length > 1 && JSON.stringify(r.args).length < 20000), fits)) {
  const L = Array.from(t.ret.fixef, (_, i) => (i === 1 ? 1 : 0));
  chains.push({ fit: { id: 'models/lmer/lmer', args: t.args }, calls: [{ id: 'models/kenwardRoger/kenwardRoger', args: [] }, { id: 'models/lmerTest/lmerContest', args: [L] }, { id: 'models/lmerTest/lmerContest', args: [[L], { joint: false, ddf: 'Kenward-Roger' }] },
    { id: 'models/mixedBoot/bootMerLmer', args: [{ $cb: 'fixefAndSigma' }, { nsim: 3, seed: 5 }] }, { id: 'models/mixedConfint/confintLmer', args: [{ method: 'boot', nsim: 5, seed: 5 }] }] });
}
for (const t of spread(trace('models/glmer/glmer').filter((r) => 'ret' in r && r.args.every(plain) && JSON.stringify(r.args).length < 20000), Math.ceil(fits / 3))) {
  chains.push({ fit: { id: 'models/glmer/glmer', args: t.args }, calls: [{ id: 'models/mixedBoot/bootMerGlmer', args: [{ $cb: 'fixefOnly' }, { nsim: 2, seed: 5 }] }] });
}
for (const t of spread(trace('htest/free1way/free1way').filter((r) => 'ret' in r && r.args.every(plain)), fits)) {
  chains.push({ fit: { id: 'htest/free1way/free1way', args: t.args }, calls: [{ id: 'htest/free1way/free1wayConfint', args: [] }, { id: 'htest/free1way/free1wayConfint', args: [{ level: 0.9 }] }, { id: 'htest/free1way/free1waySummary', args: [] }] });
}
// The functions that take a function
const cb = (name) => ({ $cb: name });
const one = (id, ...args) => ({ id, args });
const callbacks = {
  rosen: (p) => 100 * (p[1] - p[0] * p[0]) * (p[1] - p[0] * p[0]) + (1 - p[0]) * (1 - p[0]),
  rosenGrad: (p) => [-400 * p[0] * (p[1] - p[0] * p[0]) - 2 * (1 - p[0]), 200 * (p[1] - p[0] * p[0])],
  quartic: (p) => p.reduce((s, v, i) => s + (v - i - 1) * (v - i - 1) * (1 + v * v), 0),
  cauchy: (x) => 1 / (1 + x * x),
  cubic: (x) => x * x * x - 2 * x - 5,
  curves: (p) => [p[0] * p[1], p[0] * p[0] - p[1], p[1] / (1 + p[0] * p[0])],
  lotka: (t, y, parms) => [parms[0] * y[0] - parms[1] * y[0] * y[1], parms[1] * y[0] * y[1] - parms[2] * y[1]],
  mean: (v) => v.reduce((s, x) => s + x, 0) / v.length,
  range: (v) => [Math.min(...v), Math.max(...v)],
  drift: (y, h) => Array.from({ length: h }, (_, i) => y[y.length - 1] + ((i + 1) * (y[y.length - 1] - y[0])) / Math.max(1, y.length - 1)),
  normalish: ({ a, b }) => [1.2, 2.3, 2.9, 4.4, 5.1].reduce((s, y, i) => s + (y - a - b * i) * (y - a - b * i), 0) * 2,
  fixefAndSigma: (fit) => [...fit.fixef, fit.sigma],
  fixefOnly: (fit) => [...fit.fixef],
};
const parms = [1, 0.1, 0.5];
const sys = [[10, 5], [0, 0.5, 1, 2, 4, 8], cb('lotka'), parms];
chains.push({
  seed: 123,
  calls: [
    ...['Nelder-Mead', 'BFGS', 'CG', 'L-BFGS-B', 'SANN'].map((method) => one('optim/optim/optim', [-1.2, 1], cb('rosen'), { method })),
    ...['BFGS', 'CG', 'L-BFGS-B'].map((method) => one('optim/optim/optim', [-1.2, 1], cb('rosen'), { method, gr: cb('rosenGrad'), hessian: true })),
    one('optim/optim/optim', [3, 3, 3], cb('quartic'), { method: 'L-BFGS-B', lower: [1.5, 0, 0], upper: [4, 4, 2.5] }),
    one('optim/optim/optimHess', [1, 1], cb('rosen')), one('optim/optim/optimHess', [1, 1], cb('rosen'), cb('rosenGrad')),
    one('optim/nlm/nlm', cb('rosen'), [-1.2, 1]), one('optim/nlm/nlm', cb('quartic'), [3, 3, 3], { hessian: true }),
    one('optim/nlminb/nlminb', [-1.2, 1], cb('rosen')), one('optim/nlminb/nlminb', [3, 3, 3], cb('quartic'), { lower: 1.5, upper: 2.5 }),
    one('optim/constrOptim/constrOptim', [0.5, 0.4], cb('rosen'), [[-1, 0], [1, -1]], [-0.9, 0.1]), one('optim/constrOptim/constrOptim', [0.5, 0], cb('rosen'), [[-1, 0], [1, -1]], [-0.9, 0.1], { grad: cb('rosenGrad') }),
    one('numerics/integrate/integrate', cb('cauchy'), -1, 3), one('numerics/integrate/integrate', cb('cauchy'), { $n: '-Infinity' }, { $n: 'Infinity' }), one('numerics/integrate/integrate', cb('cauchy'), 0, { $n: 'Infinity' }),
    one('numerics/integrate/uniroot', cb('cubic'), 0, 4), one('numerics/integrate/uniroot', cb('cubic'), 3, 4), one('numerics/integrate/optimize', cb('cubic'), 0, 3), one('numerics/integrate/optimize', cb('cubic'), -3, 0, { maximum: true }),
    ...['numerics/deriv/grad', 'numerics/deriv/hessian'].flatMap((id) => [one(id, cb('rosen'), [0.3, 0.7]), one(id, cb('quartic'), [1, 0, 2.5])]),
    one('numerics/deriv/jacobian', cb('curves'), [0.3, 0.7]), one('numerics/deriv/grad', cb('quartic'), [1, 2], { method: 'simple' }),
    one('numerics/ode/ode', ...sys), one('numerics/ode/ode', ...sys, { method: 'rk4' }),
    ...['mean', 'range'].flatMap((f) => [one('data/grouping/tapply', [3, 1, 4, 1, 5, 9], ['a', 'b', 'a', 'c', 'b', 'a'], cb(f)), one('data/grouping/tapply', [3, 1, 4, 1], [['a', 'b', 'a', 'b'], ['x', 'x', 'y', 'x']], cb(f)),
      one('data/grouping/aggregate', { v: [3, 1, 4, 1], w: [1, 2, 3, 5] }, { g: ['a', 'b', 'a', 'b'] }, cb(f)), one('data/grouping/aggregate', 'v ~ g', { v: [3, 1, 4, 1], g: ['a', 'b', 'a', 'b'] }, cb(f))]),
    one('timeseries/forecastUtils/tsCV', [3, 1, 4, 1, 5, 9, 2, 6], cb('drift')), one('timeseries/forecastUtils/tsCV', [3, 1, 4, 1, 5, 9, 2, 6], cb('drift'), { h: 3 }),
  ],
});
for (const options of [{ start: { a: 1, b: 1 } }, { start: { a: 1, b: 1 }, nobs: 5, method: 'Nelder-Mead' }, { start: { a: 1, b: 1 }, fixed: { b: 0.9 } }, { start: { a: 1, b: 0.5 }, lower: { a: 0, b: 0 }, upper: { a: 3, b: 0.8 } }]) {
  chains.push({ fit: { id: 'models/mle/mle', args: [cb('normalish'), options] }, calls: [{ id: 'models/mle/mleProfile', args: [] }, { id: 'models/mle/mleConfint', args: [] }, { id: 'models/mle/mleConfint', args: [{ level: 0.9 }] }] });
}
// (the functions of which the replay skipped a call that returned a value)
const changesKind = new Set(['random/rng/RNGkind', 'random/rng/setSeed', 'random/rng/getRandomSeed', 'random/rng/setRandomSeed']);
const outDir = path.join(repo, `build/replay-out-${tag}`);
let drawn = 0;
for (const id of Object.keys(names)) {
  const f = path.join(outDir, `${id}.jsonl`);
  if (changesKind.has(id) || !fs.existsSync(f) || !fs.readFileSync(f, 'utf8').includes('"Math.random"')) continue;
  drawn++;
  for (const t of spread(trace(id).filter((r) => 'ret' in r && r.args.every(plain) && (r.ms ?? 0) < 400), calls)) chains.push({ seed: 123, calls: [{ id, args: t.args }] });
}

// ---------------------------------------------------------------------------------------------------------------
// The JS

const ids = [...new Set(chains.flatMap((c) => [...(c.fit ? [c.fit.id] : []), ...c.calls.map((x) => x.id)]))];
const mods = [...new Set(['random/rng', ...ids.map((id) => id.slice(0, id.lastIndexOf('/')))])];
const entry = path.join(dir, 'entry.ts');
fs.writeFileSync(entry, mods.map((m, i) => `export * as m${i} from ${JSON.stringify(path.join(js, 'src', `${m}.ts`).replaceAll('\\', '/'))};`).join('\n'));
const bundle = path.join(dir, 'bundle.mjs');
const b = spawnSync(process.execPath, [path.join(js, 'node_modules/esbuild/bin/esbuild'), entry, '--bundle', '--format=esm', '--platform=node', `--outfile=${bundle}`, '--log-level=error'], { stdio: 'inherit' });
if (b.status !== 0) process.exit(1);
const lib = await import(pathToFileURL(bundle));
const fn = (id) => lib[`m${mods.indexOf(id.slice(0, id.lastIndexOf('/')))}`][id.slice(id.lastIndexOf('/') + 1)];

function decode(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(decode);
  if ('$n' in v) return Number(v.$n);
  if ('$u' in v) return undefined;
  if ('$cb' in v) return callbacks[v.$cb];
  if ('$f64' in v) return Float64Array.from(v.$f64.map(decode));
  if ('$ta' in v) return globalThis[v.$ta].from(v.v.map(decode));
  if ('$map' in v) return new Map(v.$map.map(([k, x]) => [decode(k), decode(x)]));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
}
function encode(v) {
  if (typeof v === 'number') return Number.isFinite(v) && !Object.is(v, -0) ? v : { $n: Object.is(v, -0) ? '-0' : String(v) };
  if (v === undefined) return { $u: 1 };
  if (typeof v === 'function') return { $fn: 1 };
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return Array.from(v, encode);
  if (v instanceof Float64Array) return { $f64: Array.from(v, encode) };
  if (ArrayBuffer.isView(v)) return { $ta: v.constructor.name, v: Array.from(v, encode) };
  if (v instanceof Map) return { $map: [...v].map(([k, x]) => [encode(k), encode(x)]) };
  if (v instanceof Set) return { $set: [...v].map(encode) };
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]));
}
const attempt = (f, results) => {
  try {
    results.push(f());
    return { ret: encode(results.at(-1)) };
  } catch (e) {
    results.push(undefined);
    return { throw: { name: e.name, message: e.message } };
  }
};
const setSeed = fn('random/rng/setSeed');
const quiet = console.warn;
console.warn = () => {};
for (const c of chains) {
  let first = [];
  if (c.fit) {
    try {
      first = [fn(c.fit.id)(...c.fit.args.map(decode))];
    } catch (e) {
      c.failed = e.message;
      continue;
    }
  } else setSeed(c.seed);
  const results = [];
  for (const x of c.calls) Object.assign(x, attempt(() => fn(x.id)(...(x.on === undefined ? first : [results[x.on]]), ...x.args.map(decode)), results));
}
console.warn = quiet;

// ---------------------------------------------------------------------------------------------------------------
// Python, several processes at a time

const jobs = Math.max(1, Math.min(8, os.cpus().length - 2));
const usable = chains.filter((c) => !c.failed);
const python1 = (file, out) => new Promise((resolve) => {
  spawn(python, [path.join(repo, 'tools/python/chains.py'), file, out], { stdio: 'inherit' }).on('exit', (status, signal) => resolve(status ?? signal));
});
const readLines = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
await Promise.all(Array.from({ length: jobs }, async (_, j) => {
  const file = path.join(dir, `${tag}-in${j}.jsonl`);
  const out = path.join(dir, `${tag}-out${j}.jsonl`);
  const mine = usable.filter((_, i) => i % jobs === j);
  const done = [];
  // (a chain that ends the process: a crash of its calls, and a new process for the rest)
  while (done.length < mine.length) {
    fs.writeFileSync(file, mine.slice(done.length).map((c) => JSON.stringify(c)).join('\n'));
    const status = await python1(file, out);
    done.push(...readLines(out));
    if (done.length < mine.length) {
      if (status === 0) throw new Error('chains.py: chains without a result');
      const message = `the process ended (${status}) in this chain`;
      done.push(JSON.stringify(mine[done.length].calls.map(() => ({ throw: { name: 'crash', message } }))));
    }
  }
  fs.writeFileSync(out, `${done.join('\n')}\n`);
}));

// ---------------------------------------------------------------------------------------------------------------
// The comparison: the largest difference of two numbers relative to the largest number beside them

function compare(a, e, at, worst) {
  if (typeof e === 'number' && typeof a === 'number') return;
  if (Array.isArray(e) || (e && typeof e === 'object')) {
    if (!a || typeof a !== 'object' || Array.isArray(a) !== Array.isArray(e)) return void (worst.other ??= `${at}: ${JSON.stringify(e).slice(0, 60)} / ${JSON.stringify(a)?.slice(0, 60)}`);
    const keys = new Set([...Object.keys(e), ...Object.keys(a)]);
    let scale = 0;
    for (const k of keys) if (typeof e[k] === 'number') scale = Math.max(scale, Math.abs(e[k]));
    for (const k of keys) {
      if (typeof e[k] === 'number' && typeof a[k] === 'number') {
        const d = e[k] === a[k] ? 0 : Math.abs(e[k] - a[k]) / (scale || 1);
        if (d > worst.rel) Object.assign(worst, { rel: d, at: `${at}.${k}: ${e[k]} / ${a[k]}` });
      } else if (k in e && k in a) compare(a[k], e[k], `${at}.${k}`, worst);
      // (a field that is undefined or null in the JS is left out in Python)
      else if (!(k in a) && (e[k] === null || (typeof e[k] === 'object' && '$u' in e[k]))) continue;
      else worst.other ??= `${at}.${k}: only in ${k in e ? 'the JS' : 'Python'}`;
    }
    return;
  }
  if (a !== e) worst.other ??= `${at}: ${JSON.stringify(e)} / ${JSON.stringify(a)}`;
}
const stats = {};
for (let j = 0; j < jobs; j++) {
  const out = fs.readFileSync(path.join(dir, `${tag}-out${j}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  usable.filter((_, i) => i % jobs === j).forEach((c, i) => {
    c.calls.forEach((x, k) => {
      const s = (stats[x.id] ??= { n: 0, exact: 0, close: 0, far: 0, errors: 0, rel: 0, notes: [] });
      const a = out[i][k];
      const what = JSON.stringify(c.fit ? [c.fit.args[0], ...x.args] : x.args).slice(0, 170);
      s.n++;
      if (x.throw) {
        if (a.throw?.message === x.throw.message) s.errors++;
        else { s.far++; s.notes.push(`${what}: JS ${x.throw.message.slice(0, 110)} / Python ${(a.throw?.message ?? 'a value').slice(0, 110)}`); }
        return;
      }
      if (a.throw) { s.far++; s.notes.push(`${what}: Python ${a.throw.name}: ${a.throw.message.slice(0, 160)}`); return; }
      const w = { rel: 0 };
      compare([a.ret], [x.ret], '', w);
      s.rel = Math.max(s.rel, w.rel);
      if (w.other || w.rel > 1e-8) { s.far++; s.notes.push(`${what}: ${w.other ?? w.at}`); } else if (w.rel > 0) s.close++; else s.exact++;
    });
  });
}
const total = { n: 0, exact: 0, close: 0, errors: 0, far: 0 };
const lines = [];
for (const [id, s] of Object.entries(stats).sort((a, b) => b[1].far - a[1].far || (a[0] < b[0] ? -1 : 1))) {
  for (const k of Object.keys(total)) total[k] += s[k];
  lines.push(`${id}: ${s.n} calls, exact ${s.exact}, close (1e-8) ${s.close}, same error ${s.errors}, different ${s.far}${s.close ? `, largest difference ${s.rel.toExponential(1)}` : ''}`, ...s.notes.slice(0, 6).map((x) => `    ${x}`));
}
const head = `${chains.length} chains (${chains.length - usable.length} fits failed), ${drawn} functions with random numbers, ${Object.keys(stats).length} functions: ${JSON.stringify(total)}`;
fs.writeFileSync(path.join(dir, `${tag}.txt`), `${head}\n\n${lines.join('\n')}\n`);
console.log(head);
console.log(lines.filter((l) => l.startsWith('    ') || !l.includes('different 0')).join('\n'));
