// Wish list, end to end with real classes: lines read by prefs.js, drafted by engine.js, explained by wishReport.
// Usage: node tests/wish-list.mjs [.local/catalog.json]   (the catalog is real class data: never commit it)
// Checks the reader on the designers' examples, a must-have placed, a must-have that can't fit its week (with the
// nearest week suggested, then placed there), Really want / Nice to have / Avoid, and that without wishes the
// drafter is unchanged (tests/engine-regression.mjs covers that against rpz-28).
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { prepare, defaultSettings, generate, wishReport } from '../engine.js';
import { makeContext, readLine, compileWishes, PRIORITY } from '../prefs.js';

const data = JSON.parse(readFileSync(process.argv[2] || new URL('../.local/catalog.json', import.meta.url), 'utf8'));
const S = defaultSettings(9);
const ctx = makeContext(data.classes, { today: '2026-12-13', weeks: 9 });
const ok = msg => console.log('  ok  ' + msg);

// ---------- the reader on the designers' own examples ----------
console.log('Reading lines');
const read = l => readLine(l, ctx);
let r = read("Must include Denis's 60 min PZE from Nov 28");
// Denis has no 60 min PZE on Nov 28 (his Nov 28 class is 30 min). With data older than that day, the card also says
// how far the data runs; with newer data (from Dec 13) it doesn't.
const lastAired = data.classes.reduce((m, c) => (c.aired > m ? c.aired : m), '').slice(0, 10);
assert.equal(r.priority, 'must'); assert.equal(r.status, 'none');
if (lastAired < '2026-11-28') assert.match(r.note, /runs to/); else assert.ok(!r.note || !/runs to/.test(r.note));
assert.ok(r.choices.length >= 1 && r.choices[0].c.instructor === 'Denis Morton');
ok(`must-have, no such class: asks, with Denis 60 PZE choices${lastAired < '2026-11-28' ? ' and a data note' : ''} (data to ${lastAired})`);
r = read("I'd really like a Christine 75 PZ Max somewhere in week 5 or 6");
assert.equal(r.priority, 'strong'); assert.equal(r.status, 'none'); assert.deepEqual(r.placement, { weeks: [5, 6] });
assert.ok(r.choices.some(c => c.target.filter && c.target.filter.type === 'PZMax' && c.target.filter.min == null));
ok('really want, no 75-min PZ Max exists: offers "Christine PZ Max" (any length), keeps weeks 5-6');
r = read("Nice to have: any of Matt's new 45 min PZ rides from December");
assert.equal(r.priority, 'nice');
if (lastAired < '2026-12-01') {
  assert.equal(r.status, 'none');
  assert.deepEqual(r.choices[0].target.filter, { instructor: 'Matt Wilpers', min: 45, type: 'PZ' });
  ok('nice to have, December not in the data yet: offers Matt 45 PZ without the month');
} else {   // Matt's Dec 10 45 min PZ is in the data from Dec 13
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.target.filter, { from: '2026-12-01', to: '2026-12-31', min: 45, type: 'PZ', instructor: 'Matt Wilpers' });
  ok('nice to have, December in the data: Matt 45 PZ from December');
}
r = read('Two Olivia classes if they fit, but not in the same week');
assert.equal(r.priority, 'nice'); assert.equal(r.status, 'ok');
assert.deepEqual(r.target, { filter: { instructor: 'Olivia Amato' }, count: 2 }); assert.deepEqual(r.placement, { apart: true });
ok('two Olivia, not in the same week');
r = read('Avoid anything over 75 minutes in week 1');
assert.equal(r.priority, 'avoid'); assert.deepEqual(r.target, { filter: { minOver: 75 }, count: 1 }); assert.deepEqual(r.placement, { weeks: [1] });
ok('avoid over 75 min in week 1');
r = read('CVV 60 Oct 24');
assert.equal(r.priority, null); assert.equal(r.status, 'none');
ok('no priority word: the card asks how much it matters');
assert.equal(read('something fun').status, 'unread');
assert.match(read('Matt or Denis 45 PZ').question, /separate lines/);
ok('a line naming no ride, or two instructors, asks instead of guessing');

// ---------- drafting with wishes ----------
const lines = {
  week2: "Must include Matt's 90 min PZE from Aug 22 in week 2",           // no 90-min ride in week 2
  maxW1: 'Must include Matt 45 PZ Max Aug 7 in week 1',                    // week 1 is endurance only
  charlotte: 'Must include Charlotte 60 PZE Sep 18',
  christine: "I'd really like a Christine 45 PZ Max in week 5 or 6",
  olivia: 'Two Olivia classes if they fit, but not in the same week',
  noMatt3: 'Avoid Matt in week 3',
  long1: 'Avoid anything over 75 minutes in week 1',
};
let n = 0;
const saved = Object.fromEntries(Object.entries(lines).map(([k, l]) => {
  const x = read(l);
  assert.equal(x.status, 'ok', `${k}: ${x.question}`);
  return [k, { id: ++n, raw: l, priority: x.priority, target: x.target, placement: x.placement }];
}));
const draftWith = prefs => {
  const index = prepare(structuredClone(data), S), wishes = compileWishes(prefs, ctx);
  const t0 = Date.now(), drafts = generate(index, S, { wishes });
  return { index, wishes, drafts, ms: Date.now() - t0 };
};
const where = (d, id) => d.slots[d.picks.findIndex(p => p && p.id === id)];

console.log('\nDrafting with 7 wishes (9 weeks)');
const prefs = Object.values(saved);
const run = draftWith(prefs);
const A = run.drafts[0];
const rep = wishReport(run.index, A, S, run.wishes, { snapshot: data.snapshot });
for (const [i, x] of rep.entries()) console.log(`  ${x.status === 'ok' ? '✓' : x.status === 'part' ? '~' : '✗'} [${PRIORITY[prefs[i].priority]}] ${prefs[i].raw}\n      ${x.lines.join('\n      ')}${x.fixes.length ? `\n      fixes: ${x.fixes.map(f => f.kind + (f.week ? ' ' + f.week : '')).join(', ')}` : ''}`);
const byKey = Object.fromEntries(rep.map(x => [x.key, x]));

// Must-have that can't fit its week: not dropped silently; nearest week offered.
const wk2 = byKey[saved.week2.id];
assert.ok(wk2.status !== 'ok'); assert.match(wk2.lines[0], /no 90-min ride in week 2/);   // 'part' when the drafter chose it for week 8 anyway
assert.deepEqual(wk2.fixes.find(f => f.kind === 'week'), { kind: 'week', week: 8 });
ok('must-have 90-min PZE in week 2: explained, nearest week 8 offered');
const w1 = byKey[saved.maxW1.id];
assert.equal(w1.status, 'no'); assert.match(w1.lines[0], /endurance week/);
const w1fix = w1.fixes.find(f => f.kind === 'week');
assert.ok(w1fix && w1fix.week > 1);
ok(`must-have PZ Max in week 1: "endurance week", nearest week ${w1fix.week}`);
// Must-have placed, in all three drafts.
const charlotteId = saved.charlotte.target.ids[0];
for (const d of run.drafts) assert.ok(where(d, charlotteId), 'Charlotte 60 PZE in every draft');
assert.equal(byKey[saved.charlotte.id].status, 'ok');
ok(`must-have Charlotte 60 PZE placed in every draft (draft A: week ${where(A, charlotteId).week} ${where(A, charlotteId).day})`);
// Avoid: no Matt in week 3, nothing over 75 in week 1, in every draft.
for (const d of run.drafts) d.picks.forEach((p, i) => {
  if (!p) return;
  if (d.slots[i].week === 3) assert.ok(!p.instructor.includes('Matt'), 'Matt in week 3');
  if (d.slots[i].week === 1) assert.ok(p.min <= 75);
});
assert.equal(byKey[saved.noMatt3.id].status, 'ok'); assert.match(byKey[saved.long1.id].lines[0], /anyway/);
ok('avoids kept in every draft ("nothing like that fits week 1 anyway" said for the long rides)');
// Really want / Nice to have: honoured, or explained.
for (const k of ['christine', 'olivia']) {
  const x = byKey[saved[k].id];
  assert.ok(x.status === 'ok' || /would cost|left out because|none of them|used in the last/.test(x.lines.join(' ')), k);
}
ok('really want / nice to have: honoured or explained');

// Apply the suggested fix: move the must-have to week 8 → placed there.
console.log('\nAfter tapping "Move to week 8"');
const fixed = prefs.map(p => (p.id === saved.week2.id ? { ...p, placement: { weeks: [8] } } : p));
const run2 = draftWith(fixed);
const id90 = saved.week2.target.ids[0];
for (const d of run2.drafts) assert.equal(where(d, id90)?.week, 8);
const rep2 = wishReport(run2.index, run2.drafts[0], S, run2.wishes, {});
assert.equal(rep2.find(x => x.key === saved.week2.id).status, 'ok');
ok(`Matt's 90-min PZE now in week 8 ${where(run2.drafts[0], id90).day} in every draft`);

// "Nice" can't bend the ramp: weekly TSS stays as close to target as without wishes.
const off = d => d.weekTss.reduce((a, w) => a + (w.actual - w.target) ** 2, 0);
const plain = draftWith([]).drafts[0];
const nice = draftWith([{ id: 1, raw: 'nice Olivia', priority: 'nice', target: { filter: { instructor: 'Olivia Amato' }, count: 2 }, placement: null }]).drafts[0];
const rms = d => Math.sqrt(off(d) / d.weekTss.length).toFixed(1);
assert.ok(Math.sqrt(off(nice) / 9) <= Math.sqrt(off(plain) / 9) + 3, `nice moved the ramp: ${rms(plain)} → ${rms(nice)}`);
ok(`a Nice to have keeps the ramp: weekly TSS off target ${rms(plain)} → ${rms(nice)} (root mean square)`);
console.log(`\nDrafting time with wishes: ${run.ms} ms for 3 drafts`);
console.log('ALL OK');
