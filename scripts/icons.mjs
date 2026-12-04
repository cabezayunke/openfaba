// Builds public/icons.svg, a sprite of the Lucide icons (https://lucide.dev, ISC) the
// page uses, from an unpacked lucide-static package:
//   npm pack lucide-static && tar xzf lucide-static-*.tgz
//   node scripts/icons.mjs package
// The page shows one with <svg class="icon"><use href="icons.svg#download"></use></svg>;
// the .icon style in style.css draws it (Lucide icons are 2px strokes, no fill).
// To add an icon, add its name below and run the script again.
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const ICONS = ['arrow-up-down', 'download', 'hard-drive-download', 'list-plus', 'pencil', 'refresh-cw', 'trash-2', 'x'];

if (!process.argv[2]) {
  console.error('Usage: node scripts/icons.mjs path/to/lucide-static [output]');
  process.exit(1);
}
const dir = process.argv[2];
const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const symbols = ICONS.map((name) => {
  const svg = readFileSync(join(dir, 'icons', `${name}.svg`), 'utf8');
  const shapes = svg.slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>')).trim().replace(/\s*\n\s*/g, '');
  return `  <symbol id="${name}" viewBox="0 0 24 24">${shapes}</symbol>`;
});
const sprite = `<!-- Lucide icons v${version} (https://lucide.dev), ISC License, Copyright (c) Lucide Icons and Contributors. Built by scripts/icons.mjs. -->
<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
${symbols.join('\n')}
</svg>
`;
writeFileSync(process.argv[3] ?? new URL('../public/icons.svg', import.meta.url), sprite);
console.log(`${ICONS.length} icons`);
