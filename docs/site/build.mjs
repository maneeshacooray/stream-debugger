// Builds the project landing page into the web export, next to the app.
// Usage: node docs/site/build.mjs <out-dir>   (the Pages workflow uses dist/about)
//
// Fills in the current version from package.json and that version's notes
// from constants/releaseNotes.json, so the page never needs a manual edit
// on release.

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const out = resolve(process.argv[2] ?? join(root, 'dist/about'));

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const notes = JSON.parse(readFileSync(join(root, 'constants/releaseNotes.json'), 'utf8'));

const escape = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const version = pkg.version;
const lines = notes[version] ?? [];
const items = lines.length
  ? lines.map((l) => `            <li>${escape(l)}</li>`).join('\n')
  : '            <li>See the release notes on GitHub.</li>';

const html = readFileSync(join(here, 'index.html'), 'utf8')
  .replaceAll('__VERSION__', escape(version))
  .replace('__WHATS_NEW__', items);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'index.html'), html);
copyFileSync(join(root, 'assets/images/icon.png'), join(out, 'icon.png'));

console.log(`Landing page for v${version} written to ${out}`);
