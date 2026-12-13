// Re-draft a past program with only the data available before it started, then compare.
// Usage: node tests/engine-regression.mjs .local/catalog.json rpz-28
// The catalog is /planner/api/catalog's JSON (tests/fetch-catalog.mjs saves it). It's RPZ's class data: keep it
// in .local/ (git-ignored), never commit it.
import { readFileSync } from 'node:fs';
import { prepare, defaultSettings, generate, alternatives } from '../engine.js';

if (!process.argv[2]) { console.error('Usage: node tests/engine-regression.mjs <catalog.json> [program slug, default rpz-28]'); process.exit(2); }
const data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const slug = process.argv[3] || 'rpz-28';
const real = data.programs.find(p => p.slug === slug);
if (!real) { console.error(`No program ${slug} in that catalog.`); process.exit(2); }
const s = { ...defaultSettings(real.weeks), asOf: real.start };
const index = prepare(structuredClone(data), s);
const byId = new Map(data.classes.map(c => [c.id, c]));

const t0 = Date.now();
const drafts = generate(index, s);
console.log(`${slug}: ${drafts.length} drafts in ${Date.now() - t0} ms, ${index.classes.length} eligible classes\n`);

const cell = c => c ? `${String(c.min).padStart(3)} ${c.type.padEnd(5)} ${String(c.tss).padStart(3)} ${c.instructor.slice(0, 9).padEnd(9)}` : ' '.repeat(26);
const A = drafts[0];
for (let w = 1; w <= real.weeks; w++) {
  const d = A.picks.filter((p, i) => A.slots[i].week === w);
  const r = real.rides.filter(x => x.week === w).map(x => byId.get(x.id));
  const wt = A.weekTss[w - 1];
  console.log(`W${w} draft ${String(wt.actual).padStart(3)}/${wt.target} | ${d.map(cell).join('|')}`);
  console.log(`   real  ${String(r.reduce((a, c) => a + (c?.tss || 0), 0)).padStart(3)}     | ${r.map(cell).join('|')}`);
}
console.log('\nDraft A instructors:', Object.entries(A.instructors).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.split(' ')[0]} ${v}`).join(', '));
const realIns = {};
real.rides.forEach(x => { const c = byId.get(x.id); if (c) realIns[c.instructor] = (realIns[c.instructor] || 0) + 1; });
console.log('Real instructors:   ', Object.entries(realIns).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.split(' ')[0]} ${v}`).join(', '));
console.log('Draft A penalties:', A.penalties, 'objective', A.objective);
console.log('Warnings:', A.warnings);
drafts.slice(1).forEach((d, k) => console.log(`Draft ${'BC'[k]}: objective ${d.objective}, shares ${d.sharedWithA} of ${d.picks.length} with A`));
const ages = A.picks.map(p => p.aired).sort();
console.log('Draft A median air date', ages[ages.length >> 1], '| classes used in a past program:', A.picks.filter(p => index.byId.get(p.id)._since != null).length);
const realOverlap = A.picks.filter(p => real.rides.some(r => r.id === p.id)).length;
console.log('Draft A classes that the designers actually picked:', realOverlap);

console.log('\nAlternatives for', A.slots[3].key);
for (const a of alternatives(index, s, A, A.slots[3].key, 5)) console.log(` Δ${String(a.delta).padStart(6)} ${a.title} · ${a.instructor} · ${a.reasons.join('; ')}`);
console.log('\nSlot reasons', A.slots[4].key, A.picks[4].title, '→', A.picks[4].reasons.join('; '));
