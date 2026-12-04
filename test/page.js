import { readFileSync } from 'fs';

const read = (file) => readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');

// public/index.html with public/app.js inlined where the page loads it, so jsdom
// runs the real script without fetching files. The CSS is left out: no test needs it.
export function pageHtml() {
  const tag = '<script src="app.js"></script>';
  const html = read('index.html');
  if (!html.includes(tag)) throw new Error(`index.html no longer loads the script with ${tag}`);
  return html.replace(tag, () => `<script>\n${read('app.js')}\n</script>`);
}
