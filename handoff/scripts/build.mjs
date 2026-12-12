// Inline engine.js into ui.html -> dist/program-designer.html (one self-contained page).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const engine = readFileSync('engine.js', 'utf8')
  .replace(/^export \{[^}]*\};?\s*$/m, '')
  .replace(/^export (function|const)/gm, '$1');
const page = readFileSync('ui.html', 'utf8').replace('/*__ENGINE__*/', () => engine);
mkdirSync('dist', { recursive: true });
writeFileSync('dist/program-designer.html', page);
console.log('dist/program-designer.html', page.length, 'bytes');
