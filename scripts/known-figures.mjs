// Builds public/known-figures.json from TAGS.md in myfaba-hacks
// (https://github.com/wansors/myfaba-hacks, the community list of figure IDs):
//   node scripts/known-figures.mjs ../myfaba-hacks/TAGS.md [output, public/known-figures.json by default]
// Some IDs are one figure sold in several languages: those are joined.
import { readFileSync, writeFileSync } from 'fs';

if (!process.argv[2]) {
  console.error('Usage: node scripts/known-figures.mjs path/to/TAGS.md [output]');
  process.exit(1);
}

const figures = {};
for (const line of readFileSync(process.argv[2], 'utf8').split('\n')) {
  const [id, language, name] = line.split('|').slice(1, 4).map((cell) => cell?.trim());
  if (!/^\d{4}$/.test(id ?? '') || !name) continue;
  figures[`K${id}`] ??= { name: [], language: [] };
  const figure = figures[`K${id}`];
  figure.name.push(name);
  figure.language.push(language);
}
for (const figure of Object.values(figures)) {
  figure.name = figure.name.join(' / ');
  figure.language = figure.language.join(', ');
}
writeFileSync(process.argv[3] ?? new URL('../public/known-figures.json', import.meta.url), `${JSON.stringify(figures, null, 1)}\n`);
console.log(`${Object.keys(figures).length} figures`);
