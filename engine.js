// RedditPZ Program Designer — drafting engine.
// Plain ES module, no dependencies. Input: the designer-data.json object + settings.
// Output: drafts (one class per slot) with score breakdowns and plain-language reasons.

const DAY_ORDER = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TYPES = ['PZE', 'PZ', 'PZMax', 'PZR', 'ProC', 'FTP', 'Other'];

// Rough TSS per minute by class type, used only to split a week's TSS target across its days.
const TSS_PER_MIN = { PZE: 0.9, PZ: 1.15, PZMax: 1.45, PZR: 0.65, ProC: 1.15, FTP: 1.2, Other: 0.8 };

// ---------- settings ----------

export function defaultSettings(weeks = 9) {
  const endurance = weeks === 9 ? [1, 5, 9] : [1, weeks];
  return {
    weeks,
    days: ['Mon', 'Wed', 'Thu', 'Sat'],
    enduranceWeeks: endurance,
    // Lengths in minutes per day; Saturday can step up late in the program.
    lengths: { Mon: 45, Wed: 45, Thu: 45, Sat: 60 },
    longSaturdays: weeks === 9 ? { 7: 75, 8: 90 } : {},
    // Weekly TSS: endurance weeks sit at `enduranceTss`; build weeks ramp linearly from start to end.
    tss: { endurance: 168, buildStart: 190, buildEnd: 235 },
    // Type weights per day role, 0 = never.
    roles: {
      endurance: { PZE: 1 },
      hard:      { PZ: 1, ProC: 0.7, PZMax: 0.5 },   // Mon and Thu in build weeks
      steady:    { PZE: 1 },                        // Wed in build weeks
      long:      { PZE: 1, PZ: 0.8 },               // Sat in build weeks
    },
    dayRoles: { Mon: 'hard', Wed: 'steady', Thu: 'hard', Sat: 'long' },
    // Program-level limits.
    limits: { maxPZMax: 2, maxPZMaxPerWeek: 1, maxPerInstructorPerWeek: 2, maxProCPerWeek: 2 },
    // Target share of program MINUTES per instructor (from rpz-25..28); anyone missing gets `otherShare`.
    instructorShares: {
      'Matt Wilpers': 0.25, 'Denis Morton': 0.17, 'Christian Vande Velde': 0.12, "Christine D'Ercole": 0.09,
      'Ben Alldis': 0.06, 'Olivia Amato': 0.06, 'Sam Yo': 0.06, 'Erik Jäger': 0.06,
      'Charlotte Weidenbach': 0.05, 'Hannah Frankson': 0.05, 'Tunde Oyeneyin': 0.015, 'Jess King': 0.015,
    },
    otherShare: 0,
    // Spin-up pattern [effort s, recovery s] used to fill the untargeted warm-up time; `default` for everyone else.
    spinPatterns: { 'Matt Wilpers': [30, 15], 'Denis Morton': [30, 30], 'Charlotte Weidenbach': [30, 30], default: [30, 30] },
    partialDataSec: 180,        // more untargeted time than this (outside warm-up and cool-down) flags partial data
    newnessHalfLifeMonths: 24,  // a class's newness score halves every this many months
    minProgramsBetweenUses: 4,  // a class used within this many programs can't be picked
    fitVsFresh: 0.5,            // 0 = only goal fit matters, 1 = freshness weighs as much as fit
    weights: { length: 1, tss: 3, type: 1.5, newness: 1, fresh: 1 },
    penalties: { balance: 6, backToBack: 8, weekTss: 0.05, mix: 60, overlap: 25, perWeekInstructor: 40 },
    // Wish list (prefs.js): points a "Really want" / "Nice to have" ride adds when picked where asked; what a
    // missing must-have filter costs; how far a must-have's TSS may sit from its slot's target (share of it).
    // Compare: a week 20 TSS off target costs 20, breaking a PZ Max/Pro Cyclist limit 60, a 3rd ride from one
    // instructor in a week 40. So a Nice can't bend the ramp, and a Really want can't break a rule.
    wishes: { strong: 25, nice: 8, mustMissing: 200, tssRoom: 0.2 },
    asOf: null,                 // ISO date: ignore classes aired and programs started on/after it (for testing)
    iterations: 20000,
  };
}

// ---------- data index ----------

export function prepare(data, settings) {
  const asOf = settings.asOf;
  const programs = data.programs
    .filter(p => !asOf || p.start < asOf)
    .sort((a, b) => a.start.localeCompare(b.start));
  const lastUse = new Map(); // classId -> { index, slug }
  const uses = new Map(); // classId -> number of prior programs that used it
  programs.forEach((p, i) => new Set(p.rides.map(r => r.id)).forEach(id => {
    if (!id) return;
    lastUse.set(id, { index: i, slug: p.slug });
    uses.set(id, (uses.get(id) || 0) + 1);
  }));
  const nowMs = Date.parse(asOf || data.snapshot.slice(0, 10));
  const classes = data.classes.filter(c =>
    !c.purged && c.tss != null && (!asOf || c.aired < asOf));
  for (const c of classes) {
    const u = lastUse.get(c.id);
    c._since = u ? programs.length - u.index : null; // 1 = used in the most recent program
    c._lastSlug = u ? u.slug : null;
    c._uses = uses.get(c.id) || 0;
    c._ageDays = (nowMs - Date.parse(c.aired)) / 864e5;
  }
  creditInstructors(data.classes);
  for (const c of data.classes) Object.assign(c, zoneProfile(c, settings));
  return { classes, byId: new Map(data.classes.map(c => [c.id, c])), programs };
}

// Zone time with the untargeted gaps filled in by rule:
//  - in the first 10 min, a gap of 60 s or more is a spin-up block at the instructor's effort/recovery pattern
//    (effort split 50/50 Z2/Z3, recovery Z1); a shorter gap is all effort (50/50 Z2/Z3);
//  - after the last target, Z1 (cool-down);
//  - anything else stays "no target", and too much of it flags the class as partial data.
// Class time runs from offset 60 s (after the pre-roll) to 60 s + length.
export function zoneProfile(c, s) {
  const L = c.min * 60, t0 = 60, t1 = 60 + L;
  if (!c.seg) {
    const z = c.zoneSec ? c.zoneSec.slice() : null;
    const got = z ? z.reduce((a, b) => a + b, 0) : 0;
    return { _zone: z, _noTarget: Math.max(0, L - got), _spin: null, _partial: !z || L - got > s.partialDataSec };
  }
  const [on, off] = (s.spinPatterns || {})[c.instructor] || (s.spinPatterns || {}).default || [30, 30];
  const z = [0, 0, 0, 0, 0, 0, 0], spin = [];
  let noTarget = 0, cursor = t0;
  const fillGap = (a, b, last) => {                  // [a, b) untargeted, in offsets
    const g = b - a; if (g <= 0) return;
    if (last) { z[0] += g; spin.push([a, b - 1, 1]); return; }
    if (a < t0 + 600) {
      if (g < 60) { z[1] += g / 2; z[2] += g / 2; spin.push([a, a + g / 2 - 1, 2], [a + g / 2, b - 1, 3]); return; }
      let t = a, k = 0;
      while (t < b) {                                  // effort, recovery, effort, ...
        const e = Math.min(on, b - t), zone = k % 2 ? 3 : 2;
        z[zone - 1] += e; spin.push([t, t + e - 1, zone]); t += e; k++;
        const r = Math.min(off, b - t);
        if (r > 0) { z[0] += r; spin.push([t, t + r - 1, 1]); t += r; }
      }
      return;
    }
    noTarget += g;
  };
  for (let i = 0; i < c.seg.length; i += 3) {
    const a = Math.max(c.seg[i], t0), b = Math.min(c.seg[i + 1] + 1, t1), zone = c.seg[i + 2];
    if (b <= a) continue;
    if (a > cursor) fillGap(cursor, a, false);
    z[zone - 1] += b - a;
    cursor = Math.max(cursor, b);
  }
  if (cursor < t1) fillGap(cursor, t1, true);
  return { _zone: z, _noTarget: noTarget, _spin: spin, _partial: noTarget > s.partialDataSec };
}

// Which instructors get credit for a class: a duo like "Denis & Matt" splits it between both.
export function creditInstructors(classes) {
  const byFirst = {};
  for (const c of classes) if (c.instructor && !c.instructor.includes('&')) byFirst[c.instructor.split(' ')[0]] = c.instructor;
  for (const c of classes) {
    if (c._credit) continue;
    const parts = (c.instructor || '').split('&').map(x => x.trim()).filter(Boolean);
    const names = parts.length > 1 ? parts.map(x => byFirst[x.split(' ')[0]] || x) : [c.instructor];
    c._credit = names.map(n => [n, 1 / names.length]);
  }
}

// ---------- slots ----------

export function buildSlots(s) {
  const buildWeeks = [];
  for (let w = 1; w <= s.weeks; w++) if (!s.enduranceWeeks.includes(w)) buildWeeks.push(w);
  const weekTarget = w => {
    if (s.enduranceWeeks.includes(w)) return s.tss.endurance;
    const k = buildWeeks.indexOf(w), n = buildWeeks.length;
    return n === 1 ? s.tss.buildStart : s.tss.buildStart + (s.tss.buildEnd - s.tss.buildStart) * k / (n - 1);
  };
  const slots = [];
  for (let w = 1; w <= s.weeks; w++) {
    const endur = s.enduranceWeeks.includes(w);
    const week = s.days.map(day => {
      let min = s.lengths[day];
      if (day === 'Sat' && s.longSaturdays[w]) min = s.longSaturdays[w];
      const role = endur ? 'endurance' : s.dayRoles[day];
      let types = { ...s.roles[role] };
      if (role === 'long' && min > 60) types = { PZE: 1 }; // long Saturdays stay endurance
      if (s.finalWeekPZR && w === s.weeks && day === s.days[0]) types = { PZE: 1, PZR: 0.8 };
      const expected = min * Object.entries(types).reduce((a, [t, wt]) => a + TSS_PER_MIN[t] * wt, 0) /
        Object.values(types).reduce((a, b) => a + b, 0);
      return { key: `${w}-${day}`, week: w, day, min, role, types, expected };
    });
    const target = weekTarget(w), sum = week.reduce((a, x) => a + x.expected, 0);
    // Steady and endurance-role slots keep their natural TSS; hard/long slots absorb the rest.
    const flex = week.filter(x => x.role === 'hard' || x.role === 'long');
    const fixed = sum - flex.reduce((a, x) => a + x.expected, 0);
    const flexSum = flex.reduce((a, x) => a + x.expected, 0);
    for (const x of week) {
      x.tssTarget = flex.length && !endur
        ? (flex.includes(x) ? x.expected * (target - fixed) / flexSum : x.expected)
        : x.expected * target / sum;
      x.weekTarget = target;
      slots.push(x);
    }
  }
  return slots;
}

// ---------- per-slot scoring ----------

function slotParts(c, slot, s) {
  if (c.min !== slot.min) return null;
  if (c._partial && !s._allowPartial) return null;
  const typeW = slot.types[c.type] || 0;
  if (!typeW) return null;
  if (c._since != null && c._since < s.minProgramsBetweenUses) return null;
  const sd = 0.12 * slot.tssTarget;
  const tss = Math.exp(-0.5 * ((c.tss - slot.tssTarget) / sd) ** 2);
  const newness = Math.pow(0.5, c._ageDays / (s.newnessHalfLifeMonths * 30.44));
  const fresh = c._since == null ? 1 : 0.4 + 0.6 * (1 - Math.exp(-(c._since - s.minProgramsBetweenUses) / 4));
  return { length: 1, tss, type: typeW, newness, fresh };
}

function slotScore(p, s) {
  const w = s.weights, a = s.fitVsFresh;
  const num = (1 - a) * (w.length * p.length + w.tss * p.tss + w.type * p.type) + w.newness * p.newness + a * w.fresh * p.fresh;
  const den = (1 - a) * (w.length + w.tss + w.type) + w.newness + a * w.fresh;
  return 100 * num / den;
}

function candidatesFor(index, slots, s) {
  const out = new Map();
  for (const slot of slots) {
    const list = [];
    for (const c of index.classes) {
      const p = slotParts(c, slot, s);
      if (p) list.push({ c, p, score: slotScore(p, s) });
    }
    list.sort((x, y) => y.score - x.score);
    out.set(slot.key, list);
  }
  return out;
}

// ---------- program objective ----------

function evaluate(picks, slots, s, avoid, W = null) {
  // picks: array aligned with slots, each { c, p, score } or null
  let total = 0;
  const pen = { balance: 0, backToBack: 0, weekTss: 0, mix: 0, overlap: 0, perWeekInstructor: 0 };
  const insCount = {}, insMin = {}, weekTss = {}, weekIns = {}, weekPZMax = {}, weekProC = {};
  let pzmax = 0;
  picks.forEach((k, i) => {
    if (!k) return;
    const slot = slots[i], c = k.c;
    total += k.score;
    insCount[c.instructor] = (insCount[c.instructor] || 0) + 1;
    for (const [nm, f] of c._credit || [[c.instructor, 1]]) insMin[nm] = (insMin[nm] || 0) + c.min * f;
    weekTss[slot.week] = (weekTss[slot.week] || 0) + c.tss;
    const wi = `${slot.week}|${c.instructor}`;
    weekIns[wi] = (weekIns[wi] || 0) + 1;
    if (c.type === 'PZMax') { pzmax++; weekPZMax[slot.week] = (weekPZMax[slot.week] || 0) + 1; }
    if (c.type === 'ProC') weekProC[slot.week] = (weekProC[slot.week] || 0) + 1;
    const prev = picks[i - 1];
    if (prev && prev.c.instructor === c.instructor) pen.backToBack += 1;
    for (const d of avoid) if (d.has(c.id)) pen.overlap += 1;
  });
  // Balance on minutes: each 45 minutes off target counts like one ride off.
  const totalMin = slots.reduce((a, x) => a + x.min, 0);
  const names = new Set([...Object.keys(insMin), ...Object.keys(s.instructorShares)]);
  for (const name of names) {
    const target = totalMin * (s.instructorShares[name] ?? s.otherShare);
    pen.balance += (((insMin[name] || 0) - target) / 45) ** 2;
  }
  for (const w of new Set(slots.map(x => x.week))) {
    const t = slots.find(x => x.week === w).weekTarget;
    pen.weekTss += ((weekTss[w] || 0) - t) ** 2;
    if ((weekPZMax[w] || 0) > s.limits.maxPZMaxPerWeek) pen.mix += weekPZMax[w] - s.limits.maxPZMaxPerWeek;
    if ((weekProC[w] || 0) > s.limits.maxProCPerWeek) pen.mix += weekProC[w] - s.limits.maxProCPerWeek;
  }
  for (const v of Object.values(weekIns)) if (v > s.limits.maxPerInstructorPerWeek) pen.perWeekInstructor += v - s.limits.maxPerInstructorPerWeek;
  if (pzmax > s.limits.maxPZMax) pen.mix += pzmax - s.limits.maxPZMax;
  let objective = total;
  for (const k of Object.keys(pen)) objective -= s.penalties[k] * pen[k];
  const wish = wishScore(picks, slots, W);
  objective += wish.bonus - wish.pen;
  return { objective, total, pen, insCount, insMin, totalMin, weekTss, wish };
}

// ---------- search ----------

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SHORTLIST = 30;

export function draft(index, settings, opts = {}) {
  const s = settings, seed = opts.seed ?? 1, locks = opts.locks || {}, avoid = (opts.avoid || []).map(d => new Set(d.picks.map(p => p && p.id)));
  const rand = rng(seed);
  const slots = buildSlots(s);
  const W = opts._wish !== undefined ? opts._wish : wishContext(index, s, opts.wishes);
  let cands = opts._cands || applyWishes(candidatesFor(index, slots, s), slots, W);
  // Must-have rides become locked slots (where the ramp and class-type rules allow); the designer's locks win.
  const allLocks = { ...(opts._mustLocks || placeMusts(index, slots, s, W, locks, opts.exclude).locks), ...locks };
  // Classes the designer removed never come back in this design.
  if (opts.exclude && opts.exclude.size) cands = new Map([...cands].map(([k, l]) => [k, l.filter(x => !opts.exclude.has(x.c.id))]));
  const warnings = [];
  const picks = new Array(slots.length).fill(null);
  const used = new Set();

  // Locked slots first.
  slots.forEach((slot, i) => {
    const id = allLocks[slot.key];
    if (!id) return;
    const c = index.byId.get(id);
    const p = (c && slotParts(c, slot, { ...s, minProgramsBetweenUses: 0 })) || { length: 0, tss: 0, type: 0, newness: 0, fresh: 0 };
    picks[i] = { c, p, score: slotScore(p, s), locked: true };
    used.add(id);
  });

  // Greedy fill, hardest slots first, small random tie-break so seeds differ.
  const order = slots.map((x, i) => i).filter(i => !picks[i])
    .sort((a, b) => cands.get(slots[a].key).length - cands.get(slots[b].key).length);
  for (const i of order) {
    const list = cands.get(slots[i].key).slice(0, SHORTLIST * 2);
    let best = null, bestVal = -Infinity;
    for (const k of list) {
      if (used.has(k.c.id)) continue;
      picks[i] = k;
      const v = evaluate(picks, slots, s, avoid, W).objective + rand() * 6;
      if (v > bestVal) { bestVal = v; best = k; }
    }
    picks[i] = best;
    if (best) used.add(best.c.id);
    else warnings.push(`No eligible class for week ${slots[i].week} ${slots[i].day} (${slots[i].min} min ${Object.keys(slots[i].types).join('/')})`);
  }

  // Simulated annealing over unlocked slots.
  const free = slots.map((x, i) => i).filter(i => !picks[i]?.locked && picks[i]);
  let cur = evaluate(picks, slots, s, avoid, W).objective;
  const iters = s.iterations;
  for (let it = 0; it < iters && free.length; it++) {
    const temp = 20 * (1 - it / iters) + 0.05;
    const i = free[Math.floor(rand() * free.length)];
    if (rand() < 0.6) {
      const list = cands.get(slots[i].key);
      const k = list[Math.floor(rand() * Math.min(SHORTLIST, list.length))];
      if (!k || used.has(k.c.id)) continue;
      const old = picks[i];
      picks[i] = k;
      const v = evaluate(picks, slots, s, avoid, W).objective;
      if (v >= cur || rand() < Math.exp((v - cur) / temp)) { cur = v; used.delete(old.c.id); used.add(k.c.id); }
      else picks[i] = old;
    } else {
      const j = free[Math.floor(rand() * free.length)];
      if (i === j) continue;
      const a = picks[i], b = picks[j];
      const pa = slotParts(b.c, slots[i], s), pb = slotParts(a.c, slots[j], s);
      if (!pa || !pb || banned(W, slots[i], b.c) || banned(W, slots[j], a.c)) continue;
      picks[i] = { c: b.c, p: pa, score: slotScore(pa, s) };
      picks[j] = { c: a.c, p: pb, score: slotScore(pb, s) };
      const v = evaluate(picks, slots, s, avoid, W).objective;
      if (v >= cur || rand() < Math.exp((v - cur) / temp)) cur = v;
      else { picks[i] = a; picks[j] = b; }
    }
  }

  return finish(picks, slots, s, avoid, seed, warnings, W);
}

// Rebuild a draft from chosen class IDs (after a manual swap or lock change).
export function assemble(index, settings, ids, lockedKeys = [], opts = {}) {
  const s = settings, slots = buildSlots(s), warnings = [];
  const picks = slots.map((slot, i) => {
    const c = ids[i] && index.byId.get(ids[i]);
    if (!c) return null;
    if (c._ageDays == null) c._ageDays = (Date.parse(s.asOf || '2100-01-01') - Date.parse(c.aired)) / 864e5;
    const p = slotParts(c, slot, s) || slotParts(c, slot, { ...s, minProgramsBetweenUses: 0, _allowPartial: true }) ||
      { length: 0, tss: 0, type: 0, newness: 0, fresh: 0 };
    return { c, p, score: slotScore(p, s), locked: lockedKeys.includes(slot.key) };
  });
  return finish(picks, slots, s, [], null, warnings, wishContext(index, s, opts.wishes));
}

function finish(picks, slots, s, avoid, seed, warnings, W = null) {
  const ev = evaluate(picks, slots, s, avoid, W);
  for (const [name, share] of Object.entries(s.instructorShares)) {
    const got = (ev.insMin[name] || 0) / ev.totalMin;
    if (Math.abs(got - share) * ev.totalMin >= 90) warnings.push(`${name}: ${pct(got)} of minutes vs a target of ${pct(share)}`);
  }
  return {
    seed, slots,
    picks: picks.map((k, i) => k && { ...describePick(k, slots[i], ev, s), wished: wishedAt(W, slots[i], k.c) }),
    weekTss: slots.filter(x => x.day === s.days[0]).map(x => ({ week: x.week, target: Math.round(x.weekTarget), actual: ev.weekTss[x.week] || 0 })),
    instructors: ev.insCount,
    instructorMinutes: ev.insMin,
    totalMinutes: ev.totalMin,
    objective: Math.round(ev.objective * 10) / 10,
    penalties: ev.pen,
    wish: ev.wish,
    warnings,
  };
}

function describePick(k, slot, ev, s) {
  const c = k.c;
  return {
    id: c.id, title: c.title, instructor: c.instructor, min: c.min, type: c.type, tss: c.tss, aired: c.aired,
    zoneSec: c._zone || c.zoneSec, rawZoneSec: c.zoneSec, noTarget: c._noTarget || 0, partial: !!c._partial, seg: c.seg || null, spin: c._spin || null, score: Math.round(k.score), locked: !!k.locked, uses: c._uses || 0, lastUsed: c._lastSlug || null,
    parts: k.p, reasons: reasons(c, slot, k.p, ev, s),
  };
}

const pct = x => `${Math.round(x * 100)}%`;

function reasons(c, slot, p, ev, s) {
  const r = [];
  const diff = c.tss - Math.round(slot.tssTarget);
  r.push(`${Math.abs(diff) <= 3 ? '+' : '−'} TSS ${c.tss} vs ${Math.round(slot.tssTarget)} target`);
  r.push(`${c._since == null ? '+ never used in a program' : `${c._since >= 8 ? '+' : '−'} last used ${c._lastSlug}`}`);
  const months = Math.round(c._ageDays / 30.44);
  r.push(`${months <= 12 ? '+' : '−'} aired ${c.aired}${months <= 12 ? ` (${months} mo ago)` : ''}`);
  if (ev) {
    for (const [nm] of c._credit || [[c.instructor, 1]]) {
      const t = s.instructorShares[nm] ?? s.otherShare, got = (ev.insMin[nm] || 0) / ev.totalMin;
      r.push(`${(got - t) * ev.totalMin > 45 ? '−' : '+'} ${nm.split(' ')[0]} at ${pct(got)} of minutes vs ${pct(t)} target`);
    }
  }
  return r;
}

// ---------- alternatives for one slot ----------

export function alternatives(index, settings, d, slotKey, n = 10, exclude = new Set(), opts = {}) {
  const s = settings, slots = d.slots, i = slots.findIndex(x => x.key === slotKey);
  const W = wishContext(index, s, opts.wishes);
  const slot = slots[i];
  const picks = d.picks.map((p, j) => {
    if (!p) return null;
    const c = index.byId.get(p.id);
    return { c, p: p.parts, score: p.score };
  });
  const base = evaluate(picks, slots, s, [], W).objective;
  const usedIds = new Set([...d.picks.map(p => p && p.id), ...exclude]);
  const out = [];
  for (const c of index.classes) {
    if (usedIds.has(c.id) || banned(W, slot, c)) continue;
    const p = slotParts(c, slot, s);
    if (!p) continue;
    const old = picks[i];
    picks[i] = { c, p, score: slotScore(p, s) };
    const ev = evaluate(picks, slots, s, [], W);
    out.push({ id: c.id, title: c.title, instructor: c.instructor, type: c.type, tss: c.tss, aired: c.aired, uses: c._uses || 0,
      score: Math.round(picks[i].score), delta: Math.round((ev.objective - base) * 10) / 10,
      reasons: reasons(c, slot, p, ev, s) });
    picks[i] = old;
  }
  out.sort((a, b) => b.delta - a.delta);
  // Keep the list varied: at most 2 per instructor.
  const per = {}, picked = [];
  for (const a of out) {
    if ((per[a.instructor] = (per[a.instructor] || 0) + 1) > 2) continue;
    picked.push(a);
    if (picked.length === n) break;
  }
  return picked;
}

// ---------- 2–3 drafts ----------

export function generate(index, settings, opts = {}) {
  const count = opts.count ?? 3, seeds = opts.seeds || [11, 23, 37];
  const slots = buildSlots(settings);
  const _wish = wishContext(index, settings, opts.wishes);
  const _cands = applyWishes(candidatesFor(index, slots, settings), slots, _wish);
  const _mustLocks = placeMusts(index, slots, settings, _wish, opts.locks || {}, opts.exclude).locks;
  const drafts = [];
  for (let k = 0; k < count; k++) {
    const d = draft(index, settings, { seed: seeds[k], locks: opts.locks, exclude: opts.exclude, avoid: drafts, _cands, _wish, _mustLocks });
    if (drafts.length) {
      const a = new Set(drafts[0].picks.map(p => p && p.id));
      d.sharedWithA = d.picks.filter(p => p && a.has(p.id)).length;
    }
    drafts.push(d);
  }
  return drafts;
}

// ---------- wish list (prefs.js reads the lines; FEATURES 13a) ----------
// A wish: { key, raw, priority: must|strong|nice|avoid, ids (Set, one class or a few) or null, test(c), count,
// weeks (Set) or null, days (Set) or null, apart, anyway }. With no wishes every function here is a no-op, so
// drafts come out exactly as before.

const WISH_DEFAULT = { strong: 25, nice: 8, mustMissing: 200, tssRoom: 0.2 };
const DAY_FULL = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
const TYPE_WORD = { PZE: 'PZE', PZ: 'PZ', PZMax: 'PZ Max', PZR: 'Recovery', ProC: 'Pro Cyclist', FTP: 'FTP', Other: 'Other' };
const inPlace = (w, slot) => (!w.weeks || w.weeks.has(slot.week)) && (!w.days || w.days.has(slot.day));

/** Which wishes each class matches, worked out once per draft (the scorer looks it up per pick). */
export function wishContext(index, s, wishes) {
  if (!wishes || !wishes.length) return null;
  const hits = new Map();
  for (const c of index.byId.values()) wishes.forEach((w, k) => {
    if (!w.test(c)) return;
    let a = hits.get(c.id); if (!a) hits.set(c.id, a = []);
    a.push(k);
  });
  return { wishes, hits, weights: { ...WISH_DEFAULT, ...(s.wishes || {}) } };
}

/** An Avoid keeps the class out of the slots it names (every slot when it names none). */
function banned(W, slot, c) {
  const ks = W && W.hits.get(c.id);
  return !!ks && ks.some(k => W.wishes[k].priority === 'avoid' && inPlace(W.wishes[k], slot));
}

/** The wishes a ride answers in this slot (for the grid's ★). */
function wishedAt(W, slot, c) {
  const ks = W && W.hits.get(c.id);
  if (!ks) return null;
  const got = ks.filter(k => W.wishes[k].priority !== 'avoid' && inPlace(W.wishes[k], slot)).map(k => W.wishes[k].key);
  return got.length ? got : null;
}

/** Avoided classes leave each slot's list; wished ones (up to 15) go to its front, so the search tries them. */
function applyWishes(cands, slots, W) {
  if (!W) return cands;
  const out = new Map();
  for (const slot of slots) {
    const list = cands.get(slot.key).filter(x => !banned(W, slot, x.c));
    const want = list.filter(x => wishedAt(W, slot, x.c)).slice(0, 15);
    const ws = new Set(want);
    out.set(slot.key, want.length ? [...want, ...list.filter(x => !ws.has(x))] : list);
  }
  return out;
}

/** Bonus for wished rides picked where asked (up to each wish's count), penalties for missing must-have filters
 *  and for "not in the same week" broken. */
function wishScore(picks, slots, W) {
  if (!W) return { bonus: 0, pen: 0 };
  const got = new Array(W.wishes.length).fill(0), byWeek = W.wishes.map(() => ({}));
  picks.forEach((k, i) => {
    const ks = k && W.hits.get(k.c.id);
    if (!ks) return;
    for (const j of ks) {
      const w = W.wishes[j];
      if (w.priority === 'avoid' || !inPlace(w, slots[i])) continue;
      got[j]++;
      if (w.apart) byWeek[j][slots[i].week] = (byWeek[j][slots[i].week] || 0) + 1;
    }
  });
  const g = W.weights;
  let bonus = 0, pen = 0;
  W.wishes.forEach((w, j) => {
    if (w.priority === 'avoid') return;
    const ok = Math.min(got[j], w.count), unit = w.priority === 'nice' ? g.nice : g.strong;
    if (w.priority === 'strong' || w.priority === 'nice') bonus += unit * ok;
    else if (!w.ids) pen += g.mustMissing * (w.count - ok);       // a must-have filter: the drafter picks which
    if (w.apart) for (const v of Object.values(byWeek[j])) if (v > 1) pen += unit * (v - 1);
  });
  return { bonus, pen };
}

/** The slots a must-have class may take: same length, in its weeks/days, a class type the slot plans, and a TSS
 *  within tssRoom of the slot's target. "Anyway" keeps only length and weeks. */
function mustSlots(c, w, slots, W, ignorePlace = false) {
  const room = W.weights.tssRoom;
  return slots.filter(slot => slot.min === c.min && (ignorePlace || inPlace(w, slot)) &&
    (w.anyway || (slot.types[c.type] && Math.abs(c.tss - slot.tssTarget) <= room * slot.tssTarget)));
}

function weekCounts(slots, locks, index) {
  const n = {};
  for (const slot of slots) { const id = locks[slot.key], c = id && index.byId.get(id); if (c) countIn(n, slot.week, c); }
  return n;
}
function countIn(n, week, c) {
  const x = n[week] || (n[week] = { PZMax: 0, ProC: 0, ins: {} });
  if (c.type === 'PZMax' || c.type === 'ProC') x[c.type]++;
  x.ins[c.instructor] = (x.ins[c.instructor] || 0) + 1;
}
function breaksLimits(n, week, c, s) {
  const x = n[week]; if (!x) return false;
  const L = s.limits;
  return (c.type === 'PZMax' && x.PZMax >= L.maxPZMaxPerWeek) || (c.type === 'ProC' && x.ProC >= L.maxProCPerWeek) ||
    (x.ins[c.instructor] || 0) >= L.maxPerInstructorPerWeek;
}

/** Must-have classes → locked slots, the hardest to place first. One that fits nowhere is left out here and
 *  explained by wishReport (never dropped silently). */
export function placeMusts(index, slots, s, W, locks = {}, exclude = new Set()) {
  const out = {};
  if (!W) return { locks: out };
  const taken = new Set(Object.keys(locks)), lockedIds = new Set(Object.values(locks));
  const items = [];
  for (const w of W.wishes) {
    if (w.priority !== 'must' || !w.ids) continue;
    for (const id of w.ids) {
      const c = index.byId.get(id);
      if (!c || c.purged || c.tss == null || lockedIds.has(id) || (exclude && exclude.has(id))) continue;
      items.push({ w, c, fits: mustSlots(c, w, slots, W) });
    }
  }
  items.sort((a, b) => a.fits.length - b.fits.length);
  const counts = weekCounts(slots, locks, index);
  for (const it of items) {
    let best = null, bestD = Infinity;
    for (const slot of it.fits) {
      if (taken.has(slot.key) || (!it.w.anyway && breaksLimits(counts, slot.week, it.c, s))) continue;
      const d = Math.abs(it.c.tss - slot.tssTarget);
      if (d < bestD) { bestD = d; best = slot; }
    }
    if (best) { out[best.key] = it.c.id; taken.add(best.key); countIn(counts, best.week, it.c); }
  }
  return { locks: out };
}

// ---------- the report after drafting ----------

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const niceDate = d => (d ? `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}, ${d.slice(0, 4)}` : 'no date');
const label = c => `${(c.instructor || '').split(' ')[0]}'s ${c.min} min ${TYPE_WORD[c.type] || c.type} (${niceDate(c.aired)})`;
const slotWords = x => `week ${x.week}'s ${x.min}-min ${DAY_FULL[x.day]} ride`;
const whereWords = x => `week ${x.week}, ${DAY_FULL[x.day]}`;
function weeksWords(w) {
  const b = [];
  if (w.weeks) { const a = [...w.weeks].sort((x, y) => x - y); b.push(a.length === 1 ? `week ${a[0]}` : `weeks ${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}`); }
  if (w.days) b.push([...w.days].map(d => DAY_FULL[d] + 's').join(' or '));
  return b.length ? b.join(' on ') : 'this plan';
}
function roleWords(x) {
  if (x.role === 'endurance') return `week ${x.week} is an endurance week (PZE only)`;
  if (x.role === 'long' && x.min > 60) return 'long Saturdays are PZE only';
  return `that ride takes ${Object.keys(x.types).map(t => TYPE_WORD[t]).join(' or ')}`;
}
/** "45 min on Monday, Wednesday and Thursday; 60 min on Saturday; 75 min on Saturday in week 7" */
function lengthsWords(slots) {
  const weeks = new Set(slots.map(x => x.week)).size, by = new Map();
  for (const x of slots) { const m = by.get(x.min) || by.set(x.min, new Map()).get(x.min); (m.get(x.day) || m.set(x.day, []).get(x.day)).push(x.week); }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([min, days]) => {
    const all = [...new Set(slots.map(x => x.week))], list = a => a.length > 1 ? `weeks ${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : `week ${a[0]}`;
    const parts = [...days.entries()].map(([d, ws]) => ws.length >= weeks ? DAY_FULL[d]
      : ws.length > weeks / 2 ? `${DAY_FULL[d]} except ${list(all.filter(x => !ws.includes(x)))}` : `${DAY_FULL[d]} in ${list(ws)}`);
    return `${min} min on ${parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0]}`;
  }).join('; ');
}

function diagnoseMust(index, slots, s, W, w, id, c, opts) {
  if (!c) return { why: `it isn't in the class data${opts.snapshot ? ` (data from ${opts.snapshot.slice(0, 10)})` : ''}.` };
  if (opts.exclude && opts.exclude.has(id)) return { why: 'you removed it from this design (Settings › Removed from this design).' };
  if (c.purged) return { why: 'it is no longer on Peloton.' };
  if (c.tss == null) return { why: "it has no TSS in Sourdough's data, so the planner can't place it." };
  const designer = new Set(Object.keys(opts.locks || {}));
  const sameLen = slots.filter(x => x.min === c.min);
  if (!sameLen.length) return { why: `there's no ${c.min}-min ride in this plan (${lengthsWords(slots)}).` };
  const here = sameLen.filter(x => inPlace(w, x));
  let why;
  if (!here.length) why = `there's no ${c.min}-min ride in ${weeksWords(w)} (${lengthsWords(slots)}).`;
  else {
    const typeOk = here.filter(x => x.types[c.type]);
    if (!typeOk.length) why = `${TYPE_WORD[c.type]} isn't planned for ${slotWords(here[0])}: ${roleWords(here[0])}.`;
    else {
      const room = W.weights.tssRoom, tssOk = typeOk.filter(x => Math.abs(c.tss - x.tssTarget) <= room * x.tssTarget);
      if (!tssOk.length) {
        const x = typeOk.reduce((a, b) => (Math.abs(c.tss - b.tssTarget) < Math.abs(c.tss - a.tssTarget) ? b : a));
        why = `its TSS (${c.tss}) is too ${c.tss > x.tssTarget ? 'high' : 'low'} for ${slotWords(x)} (target ${Math.round(x.tssTarget)}).`;
      } else why = `${slotWords(tssOk[0])} is taken by a locked ride or another must-have, or it would break a weekly limit (PZ Max, Pro Cyclist, or 2 rides per instructor).`;
    }
  }
  // The nearest week that works, by the same rules (same days if asked, else any day).
  const free = mustSlots(c, { ...w, weeks: null }, slots, W).filter(x => !designer.has(x.key) && !(w.weeks && w.weeks.has(x.week)));
  let week = null;
  if (free.length) {
    const asked = w.weeks ? [...w.weeks] : [];
    const dist = x => (asked.length ? Math.min(...asked.map(a => Math.abs(a - x.week))) : 0);
    week = free.reduce((a, b) => (dist(b) < dist(a) || (dist(b) === dist(a) && b.week < a.week) ? b : a)).week;
  }
  return { why, week, anyway: here.some(x => !designer.has(x.key)) };
}

/** Why a "Really want" / "Nice to have" / must-have filter got fewer rides than asked. */
function whyShort(index, d, s, W, w, j, picks, opts) {
  const pool = index.classes.filter(c => (W.hits.get(c.id) || []).includes(j));
  if (!pool.length) {
    const any = [...index.byId.values()].some(c => (W.hits.get(c.id) || []).includes(j));
    return any ? "the classes it matches have no TSS in Sourdough's data or are no longer on Peloton."
      : `no class in the class data matches it${opts.snapshot ? ` (data from ${opts.snapshot.slice(0, 10)})` : ''}.`;
  }
  const slots = d.slots, here = slots.map((x, i) => i).filter(i => inPlace(w, slots[i]));
  const usedIds = new Set(picks.filter(Boolean).map(k => k.c.id));
  const pairs = [];
  for (const i of here) for (const c of pool) {
    if (usedIds.has(c.id) || banned(W, slots[i], c) || (opts.exclude && opts.exclude.has(c.id)) || (opts.locks || {})[slots[i].key]) continue;
    const p = slotParts(c, slots[i], s);
    if (p) pairs.push({ i, c, p });
  }
  if (!pairs.length) {
    const lens = [...new Set(here.map(i => slots[i].min))];
    const lenOk = pool.filter(c => lens.includes(c.min));
    if (!lenOk.length) return `none of them is ${lens.join(' or ')} min, the length${lens.length > 1 ? 's' : ''} planned in ${weeksWords(w)}.`;
    const typeOk = lenOk.filter(c => here.some(i => slots[i].min === c.min && slots[i].types[c.type]));
    if (!typeOk.length) return `none of them is a class type planned in ${weeksWords(w)} at that length.`;
    if (typeOk.some(c => here.some(i => slotParts(c, slots[i], { ...s, minProgramsBetweenUses: 0, _allowPartial: true }) && c._since != null && c._since < s.minProgramsBetweenUses)))
      return `the ones that fit were used in the last ${s.minProgramsBetweenUses} programs.`;
    return 'the ones that fit have partial zone data, or the slots they fit are locked or already hold a wished ride.';
  }
  // Eligible but not picked: what the best one would cost the plan, and the biggest reason.
  const base = evaluate(picks, slots, s, []);
  let best = null;
  for (const x of pairs) {
    const was = picks[x.i];
    picks[x.i] = { c: x.c, p: x.p, score: slotScore(x.p, s) };
    const ev = evaluate(picks, slots, s, []);
    picks[x.i] = was;
    if (!best || ev.objective > best.ev.objective) best = { ...x, ev };
  }
  const slot = slots[best.i];
  let worst = null, worstV = 0;
  for (const k of Object.keys(base.pen)) { const v = s.penalties[k] * (best.ev.pen[k] - base.pen[k]); if (v > worstV) { worstV = v; worst = k; } }
  const was = picks[best.i], wk = slot.week;
  const reason = {
    weekTss: `it would put week ${wk} at ${Math.round(best.ev.weekTss[wk])} TSS (target ${Math.round(slot.weekTarget)})`,
    balance: `it would push ${(best.c.instructor || '').split(' ')[0]} past their share of minutes`,
    backToBack: `it would put two ${(best.c.instructor || '').split(' ')[0]} rides in a row`,
    mix: 'it would break the PZ Max or Pro Cyclist limit',
    perWeekInstructor: `it would make 3 ${(best.c.instructor || '').split(' ')[0]} rides in week ${wk}`,
    overlap: 'it would make this draft repeat another draft',
  }[worst] || `it fits that slot less well (TSS ${best.c.tss} vs target ${Math.round(slot.tssTarget)}) than ${was ? label(was.c) : 'the ride there'}`;
  return `the best fit, ${label(best.c)} in ${whereWords(slot)}, was left out because ${reason}.`;
}

/**
 * After drafting: one entry per wish, in order. { key, status: 'ok' | 'part' | 'no', lines: [plain sentences],
 * fixes: [{ kind: 'week', week } | { kind: 'anyway' } | { kind: 'strong' }] }. opts: { locks (the designer's),
 * exclude, snapshot }.
 */
export function wishReport(index, d, s, wishes, opts = {}) {
  const W = wishContext(index, s, wishes);
  if (!W) return [];
  const slots = d.slots;
  const picks = d.picks.map(p => p && { c: index.byId.get(p.id), p: p.parts, score: p.score });
  return W.wishes.map((w, j) => {
    const at = [];
    picks.forEach((k, i) => { if (k && (W.hits.get(k.c.id) || []).includes(j)) at.push({ i, c: k.c, ok: inPlace(w, slots[i]) }); });
    const lines = [], fixes = [];
    let status = 'ok';

    if (w.priority === 'avoid') {
      const bad = at.filter(x => x.ok);
      if (bad.length) {
        status = 'no';
        for (const x of bad) lines.push(`${whereWords(slots[x.i])} has ${label(x.c)}${(opts.locks || {})[slots[x.i].key] ? ': you locked it there' : ''}.`);
      } else {
        const could = index.classes.some(c => (W.hits.get(c.id) || []).includes(j) && slots.some(x => inPlace(w, x) && slotParts(c, x, s)));
        lines.push(could ? 'Kept out.' : `Kept out. Nothing like that fits ${weeksWords(w)} anyway.`);
      }
    } else if (w.priority === 'must' && w.ids) {
      for (const id of w.ids) {
        const c = index.byId.get(id), x = at.find(a => a.c.id === id);
        if (x && x.ok) {
          const recent = c._since != null && c._since < s.minProgramsBetweenUses ? ` It was also used in ${c._lastSlug}.` : '';
          lines.push(`${c ? label(c) : id}: in ${whereWords(slots[x.i])}.${recent}`);
        } else if (x) {
          status = status === 'no' ? 'no' : 'part';
          const g = diagnoseMust(index, slots, s, W, w, id, c, opts);
          lines.push(`${label(c)}: in ${whereWords(slots[x.i])}, not ${weeksWords(w)}, because ${g.why}`);
          if (g.week) fixes.push({ kind: 'week', week: g.week });
          fixes.push({ kind: 'strong' });
        } else {
          status = 'no';
          const g = diagnoseMust(index, slots, s, W, w, id, c, opts);
          lines.push(`${c ? label(c) : 'This class'} isn't in the draft: ${g.why}` +
            (g.week ? ` Nearest week that works: week ${g.week}.` : w.weeks ? ' No other week works either.' : ''));
          if (g.week) fixes.push({ kind: 'week', week: g.week });
          if (g.anyway) fixes.push({ kind: 'anyway' });
          fixes.push({ kind: 'strong' });
        }
      }
    } else {
      const ok = at.filter(x => x.ok);
      for (const x of ok.slice(0, Math.max(w.count, 1))) lines.push(`${whereWords(slots[x.i])}: ${label(x.c)}.`);
      if (ok.length < w.count) {
        status = ok.length ? 'part' : 'no';
        lines.push(`${ok.length ? `Only ${ok.length} of ${w.count}` : 'Not picked'}: ${whyShort(index, d, s, W, w, j, picks, opts)}`);
      }
      if (w.apart) {
        const by = {};
        for (const x of ok) by[slots[x.i].week] = (by[slots[x.i].week] || 0) + 1;
        const same = Object.entries(by).filter(([, v]) => v > 1).map(([k]) => k);
        if (same.length) { status = status === 'ok' ? 'part' : status; lines.push(`Two in week ${same.join(' and ')}, though you asked for different weeks.`); }
      }
    }
    return { key: w.key, status, lines, fixes };
  });
}

export { TYPES, DAY_ORDER };
