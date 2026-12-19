// Builds the static GitHub Pages bundle into ./docs (public/* + shared/* + .nojekyll).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'docs');

fs.rmSync(DOCS, { recursive: true, force: true });
fs.mkdirSync(DOCS, { recursive: true });

fs.cpSync(path.join(ROOT, 'public'), DOCS, { recursive: true });
fs.cpSync(path.join(ROOT, 'shared'), path.join(DOCS, 'shared'), { recursive: true });
fs.writeFileSync(path.join(DOCS, '.nojekyll'), '');

const files = [];
function walk(dir, prefix = '') {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) walk(path.join(dir, ent.name), rel);
    else files.push(rel);
  }
}
walk(DOCS);
console.log(`Built GitHub Pages bundle in docs/ (${files.length} files):`);
for (const f of files.sort()) console.log(`  - ${f}`);
