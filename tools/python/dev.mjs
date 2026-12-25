#!/usr/bin/env node
// The development build of the extension module (Windows ARM64): one object per module, with a precompiled header, so that
// a small change of rStats.js compiles only what it touches. Releases are made with build.mjs, never with this.
//
//   PYTHON=<ARM64 python> node tools/python/dev.mjs [--jobs n] [--limit id,id...] [--dry]     (from the repository root)
//
// Units: the code of each module, and its bindings. A unit is compiled again when its text, or the text of anything it
// names (function declarations, structs, templates; through each other), changed. Line numbers do not count. A change in
// port/runtime compiles everything again. The flags are those of the last build.mjs, whose py_module.obj and libraries
// it also links, without the profile. The package is left in build/python/dev-arm64/pkg (PYRSTATS_SRC of check.mjs).
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const repo = process.cwd().replaceAll('\\', '/');
const generated = `${repo}/port/generated`;
const release = `${repo}/build/python/win-arm64`;
const out = `${repo}/build/python/dev-arm64`;
const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const jobs = Number(opt('--jobs', 6));
const limit = opt('--limit', '')?.split(',').filter(Boolean);
const dry = argv.includes('--dry');
fs.mkdirSync(`${out}/u`, { recursive: true });

const read = (f) => fs.readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const write = (f, t) => { if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== t) fs.writeFileSync(f, t); };
const plain = (t) => t.replace(/\.ts:\d+/g, '.ts');
const hash = (...t) => { const h = createHash('sha256'); t.forEach((x) => h.update(x).update('\0')); return h.digest('hex'); };
const t0 = Date.now();
const sec = (t = t0) => ((Date.now() - t) / 1000).toFixed(1);

const api = JSON.parse(read(`${generated}/_python.json`));
const { order, imports } = JSON.parse(read(`${generated}/_modules.json`));
const closure = new Set();
const visit = (m) => { if (!closure.has(m)) { closure.add(m); (imports[m] ?? []).forEach(visit); } };
const mods = order.filter((m) => api.bindings[m]);
[...mods, 'internal/warnings'].forEach(visit);
const units = order.filter((m) => closure.has(m));

// The name before the first parenthesis outside the angle brackets
const functionName = (l) => {
  let depth = 0;
  for (let i = 0; i < l.length; i++) {
    if (l[i] === '<') depth++;
    else if (l[i] === '>' && l[i - 1] !== '-') depth--;
    else if (l[i] === '(' && depth === 0) return /(\w+)$/.exec(l.slice(0, i))?.[1];
  }
};

// The function templates: qualified name -> text (a set: overloads); taken out of the modules
const templates = new Map();
const add = (key, text) => templates.set(key, [...(templates.get(key) ?? []), text]);
const bodies = new Map();
const manual = []; // [full name, text] of the hand-written templates
for (const m of units) {
  const text = read(`${generated}/${m}.cpp`);
  const ns = /^namespace ([\w:]+) \{$/m.exec(text)[1];
  let body = text.replace(/^template <class [^\n]*\n(?:[^\n]*\n)*?}\n/gm, (x) => {
    const name = functionName(x.split('\n')[1]);
    if (!name) throw new Error(`${m}: a template without a name: ${x.slice(0, 200)}`);
    add(`${ns}::${name}`, `namespace ${ns} {\n${x}}\n`);
    return '';
  });
  let included = ''; // the text of the other hand-written files, for the names in it
  body = body.replace(/^#include "(manual\/[^"]+)".*\n/gm, (line, file) => {
    const t = read(`${repo}/port/${file}`);
    if (!/^template </m.test(t)) { included += t; return `${line}// ${hash(t)}\n`; }
    manual.push([`${ns}::${path.basename(file, '.cpp')}`, t]);
    add(`${ns}::${path.basename(file, '.cpp')}`, `namespace ${ns} {\n${line}}\n// ${hash(t)}\n`);
    return '';
  });
  bodies.set(m, { ns, body, included });
}

// What a text names, by its full name (rs::module::name): declarations of the headers, structs, templates
const defs = new Map(); // full name -> texts
const define = (w, t) => defs.set(w, [...(defs.get(w) ?? []), t]);
for (const m of units) for (const l of read(`${generated}/${m}.hpp`).split('\n')) {
  const w = /^(?!namespace|\/\/|#|\})(?:.*?[\s&*>])?(\w+)(?:\(|;| =|\{)/.exec(l)?.[1];
  if (!w) continue;
  define(`${bodies.get(m).ns}::${functionName(l) ?? w}`, l);
}
const types = read(`${generated}/_types.hpp`);
// (what is not a struct, such as a specialization for one, counts for every unit)
const common = [];
{
  let ns = '', open = null;
  const close = () => { if (open.name) define(`${open.ns}::${open.name}`, open.text.join('\n')); else common.push(open.text.join('\n')); open = null; };
  for (const l of types.split('\n')) {
    if (open) { open.text.push(l); if (l === '};') close(); continue; }
    const n = /^namespace ([\w:]+) \{$/.exec(l)?.[1];
    if (n) { ns = n; continue; }
    if (/^\}/.test(l)) { ns = ''; continue; }
    const st = /^struct (\w+)[^;]*\{/.exec(l)?.[1];
    if (st) { open = { ns, name: st, text: [l] }; if (/\};$/.test(l)) close(); continue; }
    if (l && !/^(struct \w+;|\/\/)/.test(l)) common.push(l);
  }
}
const rest = common.join('\n');
for (const [k, t] of templates) define(k, t.join(''));
for (const [k, t] of manual) define(k, t);

const words = new Map();
const wordsOf = (t) => { if (!words.has(t)) words.set(t, [...new Set(t.match(/\brs(?:::\w+)+/g))].map((w) => (defs.has(w) ? w : w.replace(/::\w+$/, ''))).filter((w) => defs.has(w))); return words.get(t); };
const memo = new Map();
const factOf = (w) => { if (!memo.has(w)) memo.set(w, { h: hash(...defs.get(w).map(plain)), to: [...new Set(defs.get(w).flatMap(wordsOf))] }); return memo.get(w); };
function named(text) {
  const seen = new Set(wordsOf(text)), q = [...seen];
  while (q.length) for (const w of factOf(q.pop()).to) if (!seen.has(w)) { seen.add(w); q.push(w); }
  return [...seen].sort();
}

const runtime = [...fs.readdirSync(`${repo}/port/runtime`).filter((f) => f.endsWith('.hpp')).sort().map((f) => read(`${repo}/port/runtime/${f}`)), ...['py_convert.hpp', 'py_node.hpp'].map((f) => read(`${repo}/port/python/${f}`))];
const [cxx, ...recorded] = JSON.parse(read(`${release}/_part0.obj.args`));
const flags = recorded.slice(0, recorded.indexOf('-c')).filter((f) => !/profile-instr/.test(f)).concat(process.env.DEV_FLAGS?.split(' ') ?? []);
const base = hash(cxx, ...flags, ...runtime, rest);

const list = [];
const order_of = new Map(units.map((m, i) => [m, i]));
for (const m of units) {
  const { body, included } = bodies.get(m);
  const header = read(`${generated}/${m}.hpp`);
  const file = m.replaceAll('/', '.');
  const make = (kind, text) => {
    const names = named(text + header + (kind ? '' : included));
    // (templates defined in the order of their modules)
    const need = [...templates].filter(([k]) => names.includes(k)).map(([, t]) => t.join(''));
    list.push({ m, id: `${file}${kind}`, src: `${out}/u/${file}${kind}.cpp`, obj: `${out}/u/${file}${kind}.obj`, text: need.join('') + text, key: hash(base, plain(text), header, ...names.map((w) => factOf(w).h)), names: names.length });
  };
  make('', body);
  const own = mods.includes(m) ? Object.values(api.bindings[m]) : [];
  if (own.length) make('.bind', `namespace rspy {\nconst std::vector<Binding>& bindings_${order_of.get(m)}() {\n  static const std::vector<Binding> v = {\n${own.join('\n')}\n  };\n  return v;\n}\n}\n`);
}
const bound = units.map((m, i) => [m, i]).filter(([m]) => mods.includes(m) && Object.keys(api.bindings[m]).length).map(([, i]) => i);
write(`${out}/_python.cpp`, `namespace rspy {\n${bound.map((i) => `const std::vector<Binding>& bindings_${i}();`).join('\n')}\nstatic std::vector<const std::vector<Binding>*> binding_parts() { return {${bound.map((i) => `&bindings_${i}()`).join(', ')}}; }\n}\n`);
write(`${out}/all.hpp`, `#include "_types.hpp"\n${units.map((m) => `#include "${m}.hpp"`).join('\n')}\n#include "py_convert.hpp"\n`);
const stale = list.filter((u) => (!limit?.length || limit.includes(u.id)) && !(fs.existsSync(u.obj) && fs.existsSync(`${u.obj}.key`) && read(`${u.obj}.key`) === u.key));
console.log(`${list.length} units, ${stale.length} to compile; read in ${sec()} s; not in a struct: ${common.length} lines`);
if (dry) { console.log([...stale].sort((a, b) => a.names - b.names).filter((_, i) => i % 40 === 0).map((u) => `${u.id} (${u.names})`).join('\n')); process.exit(0); }

const go = (args) => new Promise((resolve) => {
  let err = '';
  const c = spawn(cxx, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  c.stderr.on('data', (d) => (err += d));
  c.on('exit', (code) => resolve({ code, err }));
});
if (stale.length) {
  const pchKey = hash(base, types, ...units.map((m) => read(`${generated}/${m}.hpp`)));
  if (!fs.existsSync(`${out}/all.pch`) || !fs.existsSync(`${out}/all.key`) || read(`${out}/all.key`) !== pchKey) {
    const t = Date.now();
    const r = await go([...flags, '-x', 'c++-header', `${out}/all.hpp`, '-Xclang', '-fno-pch-timestamp', '-fpch-instantiate-templates', '-o', `${out}/all.pch`]);
    if (r.code) { console.error(r.err.slice(0, 6000)); process.exit(1); }
    fs.writeFileSync(`${out}/all.key`, pchKey);
    console.log(`header: ${sec(t)} s, ${(fs.statSync(`${out}/all.pch`).size / 1e6).toFixed(0)} MB`);
  }
  const t = Date.now();
  let next = 0;
  const failed = [], took = [];
  stale.sort((a, b) => b.text.length - a.text.length);
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < stale.length) {
      const u = stale[next++];
      const t1 = Date.now();
      fs.rmSync(`${u.obj}.key`, { force: true });
      write(u.src, u.text);
      const r = await go([...flags, '-include-pch', `${out}/all.pch`, '-w', '-c', u.src, '-o', u.obj]);
      took.push([(Date.now() - t1) / 1000, u.id]);
      if (r.code) failed.push(`${u.id}\n${r.err.slice(0, 1500)}`);
      else fs.writeFileSync(`${u.obj}.key`, u.key);
      if (took.length % 100 === 0) console.log(`${took.length} units, ${sec(t)} s, ${failed.length} failed`);
    }
  }));
  took.sort((a, b) => b[0] - a[0]);
  const sum = took.reduce((s, [x]) => s + x, 0);
  console.log(`compiled ${took.length} in ${sec(t)} s (sum ${sum.toFixed(0)} s, median ${took[took.length >> 1][0].toFixed(1)} s); slowest: ${took.slice(0, 12).map(([x, n]) => `${n} ${x.toFixed(0)}`).join(', ')}`);
  if (failed.length) { console.error(`${failed.length} failed\n${failed.slice(0, 6).join('\n')}`); process.exit(1); }
}
if (limit?.length) process.exit(0);

// ---- the module: the objects in the order of the modules
const t2 = Date.now();
const mi = `${repo}/third_party/mimalloc/include`;
if (!fs.existsSync(`${out}/py_bindings.obj`) || fs.statSync(`${out}/py_bindings.obj`).mtimeMs < fs.statSync(`${out}/_python.cpp`).mtimeMs || !fs.existsSync(`${out}/base.key`) || read(`${out}/base.key`) !== base) {
  const r = await go([`-I${out}`, ...flags.filter((f) => !/^-I.*win-arm64$/.test(f)), '-w', '-DRSTATS_MIMALLOC', `-I${mi}`, '-c', `${repo}/port/python/py_bindings.cpp`, '-o', `${out}/py_bindings.obj`]);
  if (r.code) { console.error(r.err.slice(0, 4000)); process.exit(1); }
  fs.writeFileSync(`${out}/base.key`, base);
}
// clang does not keep in a precompiled header how an exception class is copied: the type information a unit then writes
// copies the bytes, and the message of the caught error is freed memory. The linker takes the first definition: this
// object, compiled without the header and linked first, has the right one of every class.
const eh = `${out}/exceptions`;
{
  const thrown = ['js::Error', 'js::RangeError', 'js::TypeError', 'js::SyntaxError', 'js::Unsupported', 'std::bad_alloc', 'std::bad_array_new_length', 'std::bad_variant_access', 'std::bad_optional_access', 'std::bad_function_call', 'std::bad_cast', 'std::out_of_range', 'std::length_error', 'std::invalid_argument', 'std::runtime_error', 'std::logic_error', 'std::bad_weak_ptr'];
  write(`${eh}.cpp`, `#include <any>\n#include <functional>\n#include <memory>\n#include <new>\n#include <optional>\n#include <stdexcept>\n#include <variant>\n#include "js.hpp"\n${thrown.map((n, i) => `[[noreturn]] void rstats_dev_throw_${i}(const ${n}& e) { throw e; }`).join('\n')}\n`);
  const key = hash(base, read(`${eh}.cpp`));
  if (!fs.existsSync(`${eh}.key`) || read(`${eh}.key`) !== key) {
    const r = await go([...flags, '-w', '-c', `${eh}.cpp`, '-o', `${eh}.obj`]);
    if (r.code) { console.error(r.err.slice(0, 4000)); process.exit(1); }
    fs.writeFileSync(`${eh}.key`, key);
  }
}
const tag = 'aarch64-pc-windows-msvc-md';
const objs = [`${eh}.obj`, `${release}/py_module.obj`, `${out}/py_bindings.obj`, ...list.map((u) => u.obj), ...['quickjs-libregexp', 'quickjs-libunicode', 'quickjs-cutils', 'simdutf', 'js_unicode', 'mimalloc-cxx'].map((n) => `${repo}/build/${n}-${tag}.obj`)];
const python = process.env.PYTHON;
const libs = spawnSync(python, ['-c', 'import sys,os;print(os.path.join(sys.base_prefix,"libs"))'], { encoding: 'utf8' }).stdout.trim();
write(`${out}/link.rsp`, ['--target=aarch64-pc-windows-msvc', '-shared', '-fms-runtime-lib=dll', '-Xlinker', '-nodefaultlib:libcmt', ...objs, '-ladvapi32', `-L${libs}`, '-lpython3', '-o', `${out}/_core.pyd`, ...(process.env.DEV_LINK?.split(' ') ?? [])].map((a) => `"${a.replaceAll('\\', '/')}"`).join('\n'));
const r = await go([`@${out}/link.rsp`]);
if (r.code) { console.error(r.err.slice(0, 6000)); process.exit(1); }
console.log(`linked in ${sec(t2)} s: ${(fs.statSync(`${out}/_core.pyd`).size / 1e6).toFixed(0)} MB; total ${sec()} s`);
const pkg = `${out}/pkg/pyrstats`;
fs.mkdirSync(pkg, { recursive: true });
for (const f of fs.readdirSync(`${repo}/python/src/pyrstats`).filter((n) => /\.(py|typed)$/.test(n))) fs.copyFileSync(`${repo}/python/src/pyrstats/${f}`, `${pkg}/${f}`);
fs.copyFileSync(`${out}/_core.pyd`, `${pkg}/_core.pyd`);
