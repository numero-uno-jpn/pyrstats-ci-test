// docs/r-functions.md of the public repository: rStats.js's index of the functions of R, with the Python names.
//
//   node tools/python/r-functions.mjs <folder of pyrstats>        (after tools/python/build.mjs --generate-only)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const names = JSON.parse(readFileSync(path.join(repo, 'build/python/names.json'), 'utf8'));
const functions = new Map(Object.entries(names).map(([id, f]) => [id.split('/').at(-1), f.name]));
const options = new Map(Object.values(names).flatMap((f) => Object.entries(f.options ?? {})));
const python = (word) => functions.get(word) ?? options.get(word) ?? word;
// (`name`, `name(...)` and `name: value` in a description; a name of R has its package or is not one of ours)
const describe = (text) => text.replace(/`([^`]+)`/g, (all, code) => `\`${code.replace(/^[A-Za-z]\w*(?=$|[(:](?!:))/, python)}\``);

const lines = readFileSync(path.join(repo, '../rStats.js/docs/r-functions.md'), 'utf8').split(/\r?\n/);
const out = [];
const seen = new Set();
let section = [];
let rows = 0;
const flush = () => {
  if (section.some((l) => l.startsWith('| ') && !l.startsWith('| R |') && !l.startsWith('| ---'))) out.push(...section);
  section = [];
};
for (const line of lines.slice(lines.findIndex((l) => l.startsWith('## ')))) {
  if (line.startsWith('## ')) {
    flush();
    section.push(line.replace(/ \(`rStats\.js[^)]*\)$/, ''));
  } else if (line.startsWith('| R |')) section.push('| R | pyrstats | Description |');
  else if (line.startsWith('| ---') || !line.startsWith('|')) section.push(line);
  else {
    const [, r, js, ...rest] = line.split(/(?<!\\)\|/);
    const ours = [...js.matchAll(/`(\w+)`/g)].map((m) => m[1]).filter((n) => functions.has(n));
    if (!ours.length) continue;
    ours.forEach((n) => seen.add(n));
    rows++;
    section.push(`|${r}| ${ours.map((n) => `\`${functions.get(n)}\``).join(', ')} |${describe(rest.join('|'))}|`.replace(/\|\|$/, '|'));
  }
}
flush();
const head = `# R functions in pyrstats

The function of pyrstats for each function of R, by subject. \`help(rs.t_test)\` shows the arguments.
Generated from the [index of rStats.js](https://github.com/numero-uno-jpn/rStats.js/blob/main/docs/r-functions.md); do not edit.
Functions of other packages than R's own are written \`package::function()\`.

`;
mkdirSync(path.join(process.argv[2], 'docs'), { recursive: true });
writeFileSync(path.join(process.argv[2], 'docs/r-functions.md'), `${head}${out.join('\n').trimEnd()}\n`);
const missing = [...functions.keys()].filter((n) => !seen.has(n));
console.log(`docs/r-functions.md: ${rows} rows, ${seen.size} of ${functions.size} functions${missing.length ? `; not in the index: ${missing.slice(0, 20).join(', ')}` : ''}`);
