// Save the planner's class catalog locally, for tests/engine-regression.mjs and tests/ui-smoke.mjs.
// It's RPZ's class data: the output goes to .local/ (git-ignored). Never commit it.
//
// Needs your RPZ session: open https://spinzalot.github.io/rpzplanner/ signed in, then in the browser console run
//   localStorage.rpzToken
// and copy the value (it starts with rpz1.). Then, from the repo folder:
//   PowerShell:  $env:RPZ_TOKEN="rpz1...."; node tests/fetch-catalog.mjs
//   bash:        RPZ_TOKEN=rpz1.... node tests/fetch-catalog.mjs
// Optional argument: the output path (default .local/catalog.json).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const token = process.env.RPZ_TOKEN;
const out = process.argv[2] || '.local/catalog.json';
if (!token || !token.startsWith('rpz1.')) { console.error('Set RPZ_TOKEN to your RPZ session (see the comment at the top of this file).'); process.exit(2); }

const res = await fetch('https://rpz-worker.spinzalot88.workers.dev/planner/api/catalog', { headers: { Authorization: 'Bearer ' + token } });
const text = await res.text();
if (!res.ok) { console.error(`${res.status}: ${text}`); process.exit(1); }
const data = JSON.parse(text);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, text);
console.log(`${out}: ${data.classes.length} classes, ${data.programs.length} programs, snapshot ${data.snapshot}, ETag ${res.headers.get('etag')}`);
