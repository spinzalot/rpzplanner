// RPZ Planner wish list: reads plain-language lines ("Must include Denis's 60 min PZE from Nov 28") against the
// class catalog. Rules only, no AI (rpz-worker docs/DECISIONS.md "Planner wish list"): every result points at real
// classes, and a line the rules can't fully read becomes a question with choices, never a guess.
// Plain ES module, no dependencies; used by app.js and the Node tests. The drafter's side is in engine.js.

export const PRIORITY = { must: 'Must-have', strong: 'Really want', nice: 'Nice to have', avoid: 'Avoid' };
export const TYPE_NAME = { PZE: 'PZE', PZ: 'PZ', PZMax: 'PZ Max', PZR: 'Recovery', ProC: 'Pro Cyclist', FTP: 'FTP', Other: 'Other' };
const LENGTHS = new Set([5, 10, 15, 20, 30, 45, 60, 75, 90, 120]);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_RE = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';
const DAY_RE = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues|tue|wed|thurs|thu|fri|sat)s?';
export const DAY_FULL = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
const DAY_NAME = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };
const NUM_WORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, both: 2, couple: 2, pair: 2 };
const ORDINAL = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9 };
// Nicknames riders use; first and last names come from the catalog itself.
const NICKNAMES = { cvv: 'Christian Vande Velde', cde: "Christine D'Ercole", wilpers: 'Matt Wilpers' };
const NEW_DAYS = 60;   // "new" / "recent" = aired in the last 60 days

const iso = d => d.toISOString().slice(0, 10);
const monthIndex = m => MONTHS.indexOf(m.slice(0, 3));
const pad = n => String(n).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const fold = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

// ---------- instructors ----------

/** Who gets credit for a class: "Denis & Matt" counts for both (as engine.js creditInstructors). */
export function instructorsOf(c, byFirst) {
  const parts = (c.instructor || '').split('&').map(x => x.trim()).filter(Boolean);
  return parts.length > 1 ? parts.map(x => byFirst[x.split(' ')[0]] || x) : [c.instructor];
}

/** Everything the reader needs from the catalog, built once per catalog. */
export function makeContext(classes, opts = {}) {
  const solo = [...new Set(classes.map(c => c.instructor).filter(n => n && !n.includes('&') && !/multiple/i.test(n)))];
  const byFirst = {};
  for (const n of solo) byFirst[n.split(' ')[0]] = n;
  const alias = new Map();
  const add = (a, n) => { a = fold(a.toLowerCase()); if (a.length > 2 && !alias.has(a)) alias.set(a, n); };
  for (const n of solo) add(n, n);
  for (const n of solo) add(n.split(' ')[0], n);
  const lastCount = {};
  for (const n of solo) { const l = n.split(' ').slice(1).join(' '); if (l) lastCount[l] = (lastCount[l] || 0) + 1; }
  for (const n of solo) { const l = n.split(' ').slice(1).join(' '); if (l && lastCount[l] === 1) add(l, n); }
  for (const [a, n] of Object.entries(NICKNAMES)) if (solo.includes(n)) add(a, n);
  const aliases = [...alias.keys()].sort((a, b) => b.length - a.length);
  const live = classes.filter(c => !c.purged);
  const newest = live.reduce((m, c) => (c.aired && c.aired > m ? c.aired : m), '');
  return { classes: live, byFirst, alias, aliases, newest, today: opts.today || iso(new Date()), weeks: opts.weeks || 9 };
}

// ---------- matching ----------

/** Does a class match a stored filter? */
export function matchFilter(c, f, ctx) {
  if (f.instructor && !instructorsOf(c, ctx.byFirst).includes(f.instructor)) return false;
  if (f.min != null && c.min !== f.min) return false;
  if (f.minOver != null && !(c.min > f.minOver)) return false;
  if (f.minUnder != null && !(c.min < f.minUnder)) return false;
  if (f.type && c.type !== f.type) return false;
  if (f.from && !(c.aired && c.aired >= f.from)) return false;
  if (f.to && !(c.aired && c.aired <= f.to)) return false;
  return true;
}

/** The classes a stored target stands for, newest first. */
export function matchTarget(target, ctx) {
  if (target.ids) { const ids = new Set(target.ids); return ctx.classes.filter(c => ids.has(c.id)); }
  return ctx.classes.filter(c => matchFilter(c, target.filter, ctx)).sort((a, b) => (b.aired || '').localeCompare(a.aired || ''));
}

// ---------- reading a line ----------

/** The latest date with this month (and day) on or before today. */
function inferYear(m, d, today) {
  const y = +today.slice(0, 4);
  const cand = `${y}-${pad(m + 1)}-${pad(d || 1)}`;
  return cand <= today ? y : y - 1;
}

/**
 * Reads one line. Returns { raw, priority (or null: ask), target, placement, status, matches, choices, note, question }.
 * status: 'ok' (ready to save once it has a priority), 'pick' (several classes, which one?), 'none' (nothing
 * matches: closest choices offered), 'unread' (no ride named). Choices are { label, target } to tap.
 */
export function readLine(raw, ctx) {
  const line = raw.trim();
  let t = ' ' + fold(line.toLowerCase()).replace(/[’‘`]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ') + ' ';
  const cut = re => { let m; const out = []; while ((m = re.exec(t))) { out.push(m); } for (const x of out) t = t.replace(x[0], ' '.repeat(x[0].length)); return out; };
  const notes = [];
  const out = { raw: line, priority: null, target: null, placement: null, status: 'ok', matches: [], choices: [], note: null, question: null };
  const place = {};

  // "not in the same week" first: its "not" isn't an Avoid.
  if (cut(/\b(not (in )?the same week|(in )?(different|separate) weeks|spread (them )?out|apart)\b/g).length) place.apart = true;

  // Priority words. Avoid > Must > Nice > Really want; none found = ask.
  if (cut(/\b(avoid(ing)?|no more than|no|not|don'?t( want)?|do not( want)?|never|skip|exclude|without|keep (out|away)|leave out)\b/g).length) out.priority = 'avoid';
  if (cut(/\b(must[- ]haves?|must|needs?|have to|has to|required|requires?|definitely|guaranteed?|has got to)\b/g).length && !out.priority) out.priority = 'must';
  if (cut(/\b(nice to have|nice|if (it|they|possible|there'?s room) ?(fits?)?|if possible|maybe|perhaps|could|optional|bonus|would be (good|great))\b/g).length && !out.priority) out.priority = 'nice';
  if (cut(/\b(really|strongly|would love|love|wants?|important|prefer(red)?|hoping|i'?d like|would like|like)\b/g).length && !out.priority) out.priority = 'strong';

  // Dates: a day (specific class), a month, a year, or "new".
  const f = {};
  let day = null, airedDay = null;
  const today = ctx.today;
  const isoM = cut(/\b(20\d\d)-(\d\d)-(\d\d)\b/g)[0];
  if (isoM) day = `${isoM[1]}-${isoM[2]}-${isoM[3]}`;
  if (!day) {
    const m = cut(new RegExp(`\\b${MONTH_RE}\\.? (\\d{1,2})(st|nd|rd|th)?\\b(,? (20\\d\\d))?`, 'g'))[0];
    if (m) { const mi = monthIndex(m[1]), d = +m[2], y = m[5] ? +m[5] : inferYear(mi, d, today); if (d >= 1 && d <= 31) day = `${y}-${pad(mi + 1)}-${pad(d)}`; }
  }
  if (!day) {
    const m = cut(new RegExp(`\\b(\\d{1,2})(st|nd|rd|th)? (of )?${MONTH_RE}\\b(,? (20\\d\\d))?`, 'g'))[0];
    if (m) { const mi = monthIndex(m[4]), d = +m[1], y = m[6] ? +m[6] : inferYear(mi, d, today); if (d >= 1 && d <= 31) day = `${y}-${pad(mi + 1)}-${pad(d)}`; }
  }
  if (!day) {
    const m = cut(/\b(\d{1,2})\/(\d{1,2})(\/(\d{2,4}))?\b/g)[0];
    if (m && +m[1] >= 1 && +m[1] <= 12) {
      const mi = +m[1] - 1, d = +m[2], y = m[4] ? (m[4].length === 2 ? 2000 + +m[4] : +m[4]) : inferYear(mi, d, today);
      day = `${y}-${pad(mi + 1)}-${pad(d)}`;
    }
  }
  if (day) { f.from = day; f.to = day; }
  else {
    // A month on its own ("from December", "since October", "before May"), "May" only with from/in/since/before.
    const mm = cut(new RegExp(`\\b(from|in|since|after|before|during|of)? ?${MONTH_RE}\\b('?s)?( (20\\d\\d))?`, 'g'))
      .find(m => m[2] !== 'may' || m[1]);
    if (mm) {
      const mi = monthIndex(mm[2]), y = mm[5] ? +mm[5] : inferYear(mi, 1, today);
      const start = `${y}-${pad(mi + 1)}-01`, end = `${y}-${pad(mi + 1)}-${pad(lastDay(y, mi))}`;
      if (mm[1] === 'since') f.from = start;
      else if (mm[1] === 'after') f.from = iso(new Date(Date.parse(end) + 864e5));
      else if (mm[1] === 'before') f.to = iso(new Date(Date.parse(start) - 864e5));
      else { f.from = start; f.to = end; }
    } else {
      const ym = cut(/\b(from|in|since|after|before)? ?(20\d\d)\b/g)[0];
      if (ym) {
        const y = +ym[2];
        if (ym[1] === 'since') f.from = `${y}-01-01`;
        else if (ym[1] === 'after') f.from = `${y + 1}-01-01`;
        else if (ym[1] === 'before') f.to = `${y - 1}-12-31`;
        else { f.from = `${y}-01-01`; f.to = `${y}-12-31`; }
      } else if (cut(/\b(new|newer|newest|recent|recently|latest|fresh)\b/g).length) {
        f.from = iso(new Date(Date.parse(today) - NEW_DAYS * 864e5));
      }
    }
  }
  // A weekday next to the date ("Oct Sat", "Saturday Nov 28") is when it aired; otherwise it's a placement.
  for (const m of cut(new RegExp(`(\\b(on|for|in) (the )?)?\\b${DAY_RE}\\b( (slot|ride|rides))?`, 'g'))) {
    const dn = DAY_NAME[m[4].slice(0, 3)];
    const near = (f.from || f.to) && !m[2] && !m[6];
    if (near) airedDay = dn; else (place.days = place.days || []).includes(dn) || place.days.push(dn);
  }

  // Weeks: "week 5 or 6", "weeks 5-6", "first week", "last week".
  const weeks = new Set();
  for (const m of cut(/\bweeks? ?(\d)((?: ?(?:-|–|to|through|or|and|&|,|\/) ?\d)*)/g)) {
    const nums = [+m[1], ...(m[2].match(/\d/g) || []).map(Number)];
    if (/-|–|to|through/.test(m[2]) && nums.length === 2) for (let w = nums[0]; w <= nums[1]; w++) weeks.add(w);
    else nums.forEach(w => weeks.add(w));
  }
  for (const m of cut(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|last|final) week\b/g)) weeks.add(ORDINAL[m[1]] || ctx.weeks);
  for (const m of cut(/\bweek (one|two|three|four|five|six|seven|eight|nine)\b/g)) weeks.add(NUM_WORD[m[1]]);
  const badWeeks = [...weeks].filter(w => w < 1 || w > ctx.weeks);
  if (badWeeks.length) notes.push(`This plan has ${ctx.weeks} weeks, so week ${badWeeks.join(', ')} was left out.`);
  const okWeeks = [...weeks].filter(w => w >= 1 && w <= ctx.weeks).sort((a, b) => a - b);
  if (okWeeks.length) place.weeks = okWeeks;
  if (cut(/\b(anyway|regardless)\b/g).length) place.anyway = true;

  // Lengths: "over 75 minutes", "60 min", "an hour", or a usual length on its own ("CVV 60").
  for (const m of cut(/\b(over|more than|longer than|above|at least|>)\s*(\d{1,3})\s*(?:-?\s*(?:min|mins|minutes?|m)\b)?/g)) f.minOver = m[1] === 'at least' ? +m[2] - 1 : +m[2];
  for (const m of cut(/\b(under|less than|shorter than|below|at most|up to|<)\s*(\d{1,3})\s*(?:-?\s*(?:min|mins|minutes?|m)\b)?/g)) f.minUnder = m[1] === 'at most' || m[1] === 'up to' ? +m[2] + 1 : +m[2];
  const len = cut(/\b(\d{1,3})\s*-?\s*(?:min|mins|minutes?|minute|m)\b/g)[0];
  if (len) f.min = +len[1];
  else if (cut(/\b(an|one|1) ?hour( long)?\b|\bhour[- ]long\b/g).length) f.min = 60;
  else if (cut(/\b(two|2) hours?\b/g).length) f.min = 120;
  else {
    const bare = cut(/\b(\d{2,3})\b/g).map(m => +m[1]).filter(n => LENGTHS.has(n));
    if (bare.length) f.min = bare[0];
  }

  // Class type.
  if (cut(/\bpz ?max\b|\bmax\b/g).length) f.type = 'PZMax';
  else if (cut(/\bpz ?e\b|\bpze\b|\bendurance\b/g).length) f.type = 'PZE';
  else if (cut(/\bpzr\b|\brecovery\b/g).length) f.type = 'PZR';
  else if (cut(/\bpro ?c(yclist)?\b|\bproc\b/g).length) f.type = 'ProC';
  else if (cut(/\bftp\b/g).length) f.type = 'FTP';
  else if (cut(/\bpz\b|\bpower ?zones?\b/g).length) f.type = 'PZ';

  // Instructors (one per line).
  const found = new Set();
  for (const a of ctx.aliases) {
    const re = new RegExp(`\\b${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}('?s|')?(?=[^a-z]|$)`, 'g');
    if (cut(re).length) found.add(ctx.alias.get(a));
  }
  if (found.size > 1) {
    out.status = 'unread';
    out.question = `One instructor per line, please: put ${[...found].map(n => n.split(' ')[0]).join(' and ')} on separate lines.`;
    return out;
  }
  if (found.size) f.instructor = [...found][0];

  // How many: "two Olivia classes", "a couple of", "both". Digits left over at this point are counts.
  let count = 1;
  const cm = cut(/\b(one|two|three|four|five|six|seven|eight|nine|both|a couple|couple|a pair|pair|\d)\b/g)[0];
  if (cm) count = NUM_WORD[cm[1].replace(/^a /, '')] || +cm[1] || 1;
  if (count > 10) count = 10;

  if (Object.keys(place).length) out.placement = place;
  if (!Object.keys(f).length) {
    out.status = 'unread';
    out.question = 'Which rides is this about? Name an instructor, a length, a type or a date, for example "Denis 60 PZE Nov 28".';
    return out;
  }

  // Match against the catalog.
  let matches = ctx.classes.filter(c => matchFilter(c, f, ctx));
  if (airedDay) matches = matches.filter(c => c.aired && DAY_NAME[new Date(c.aired + 'T12:00:00Z').toUTCString().slice(0, 3).toLowerCase()] === airedDay);
  matches.sort((a, b) => (b.aired || '').localeCompare(a.aired || ''));
  const specific = !!day || !!airedDay;
  out.matches = matches;
  const desc = describeFilter(f);
  if (f.from && ctx.newest && f.from > ctx.newest) notes.push(`The class data runs to ${fmtDate(ctx.newest)}, so newer classes aren't in it yet.`);

  if (out.priority === 'avoid') {
    out.target = specific && matches.length && matches.length <= 10 ? { ids: matches.map(c => c.id) } : { filter: f, count: 1 };
    if (!matches.length) out.note = 'Nothing in the class data matches, so this changes nothing for now.';
  } else if (specific) {
    if (matches.length === 1) {
      out.target = { ids: [matches[0].id] };
      out.choices = closest(f, ctx, count, day).filter(x => !x.c || x.c.id !== matches[0].id);   // "Choose a different ride"
    }
    else if (matches.length > 1) {
      out.status = 'pick';
      out.question = `${matches.length} classes match. Which one did you mean?`;
      out.choices = matches.slice(0, 8).map(c => ({ label: classLabel(c), target: { ids: [c.id] }, c }));
      if (!airedDay || matches.length > 1) out.choices.push({ label: `Any of these ${matches.length} (the drafter picks)`, target: { filter: f, count } });
    } else {
      out.status = 'none';
      out.question = `No class matches ${desc}${airedDay ? ` on a ${airedDay}` : ''}. Did you mean one of these?`;
      out.choices = closest(f, ctx, count, day);
    }
  } else if (matches.length >= 1) {
    out.target = { filter: f, count };
    if (matches.length < count) notes.push(`Only ${matches.length} class${matches.length > 1 ? 'es' : ''} match${matches.length > 1 ? '' : 'es'}, so it can't get ${count}.`);
  } else {
    out.status = 'none';
    out.question = `No class matches ${desc}. Did you mean one of these?`;
    out.choices = closest(f, ctx, count, null);
  }
  if (out.status === 'none' && !out.choices.length) out.question = `No class matches ${desc}. Try fewer details.`;
  out.note = [out.note, ...notes].filter(Boolean).join(' ') || null;
  return out;
}

/** Nearby choices when nothing matches: drop one detail at a time (date, length, type, then instructor). */
function closest(f, ctx, count, day) {
  const out = [], seen = new Set();
  const tries = [['from', 'to'], ['min', 'minOver', 'minUnder'], ['type'], ['instructor']];
  for (const keys of tries) {
    if (!keys.some(k => f[k] != null)) continue;
    const g = { ...f }; keys.forEach(k => delete g[k]);
    if (!Object.keys(g).length) continue;
    const m = ctx.classes.filter(c => matchFilter(c, g, ctx));
    if (!m.length) continue;
    if (day && keys[0] === 'from') {
      // A specific class: offer the ones that aired closest to that day.
      const t = Date.parse(day);
      m.sort((a, b) => Math.abs(Date.parse(a.aired) - t) - Math.abs(Date.parse(b.aired) - t));
      for (const c of m.slice(0, 4)) if (!seen.has(c.id)) { seen.add(c.id); out.push({ label: classLabel(c), target: { ids: [c.id] }, c }); }
    } else {
      const key = JSON.stringify(g);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ label: `${cap(describeFilter(g))} (${m.length} class${m.length > 1 ? 'es' : ''})`, target: { filter: g, count } });
    }
    if (out.length >= 6) break;
  }
  return out;
}

// ---------- words for the page ----------

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
export function fmtDate(d, withYear = true) {
  if (!d) return '';
  const [y, m, dd] = d.split('-');
  return `${MONTHS[+m - 1].replace(/^./, x => x.toUpperCase())} ${+dd}${withYear ? `, ${y}` : ''}`;
}
export function classLabel(c) {
  return `${c.instructor.split(' ')[0]} · ${c.min} min ${TYPE_NAME[c.type] || c.type} · ${fmtDate(c.aired)}`;
}

/** "Matt Wilpers 45-min PZ aired in December 2026", "ride over 75 min" */
export function describeFilter(f) {
  const head = [f.instructor, f.min != null ? `${f.min}-min` : '', f.type ? TYPE_NAME[f.type] : ''].filter(Boolean).join(' ');
  let s = head ? head + (f.type ? '' : ' ride') : 'ride';
  if (f.minOver != null) s += ` over ${f.minOver} min`;
  if (f.minUnder != null) s += ` under ${f.minUnder} min`;
  const wholeMonth = f.from && f.to && f.from.slice(0, 7) === f.to.slice(0, 7) && f.from.endsWith('-01') &&
    +f.to.slice(8) === lastDay(+f.to.slice(0, 4), +f.to.slice(5, 7) - 1);
  if (f.from && f.from === f.to) s += ` from ${fmtDate(f.from)}`;
  else if (wholeMonth) s += ` aired in ${MONTH_NAMES[+f.from.slice(5, 7) - 1]} ${f.from.slice(0, 4)}`;
  else if (f.from && f.to) s += ` aired ${fmtDate(f.from)} to ${fmtDate(f.to)}`;
  else if (f.from) s += ` aired since ${fmtDate(f.from)}`;
  else if (f.to) s += ` aired by ${fmtDate(f.to)}`;
  return s;
}
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "Weeks 5 or 6 · Saturdays · not in the same week" (empty = anywhere). */
export function describePlacement(p) {
  if (!p) return '';
  const bits = [];
  if (p.weeks && p.weeks.length) bits.push(p.weeks.length === 1 ? `week ${p.weeks[0]}` : `weeks ${p.weeks.slice(0, -1).join(', ')} or ${p.weeks[p.weeks.length - 1]}`);
  if (p.days && p.days.length) bits.push(p.days.map(d => DAY_FULL[d] + 's').join(' or '));
  if (p.apart) bits.push('not in the same week');
  if (p.anyway) bits.push('even if it breaks the plan');
  return bits.join(' · ');
}

// ---------- for the drafter ----------

/** Saved wishes → what engine.js uses: { key, priority, ids, test(c), count, weeks, days, apart, anyway, raw }. */
export function compileWishes(prefs, ctx) {
  return prefs.map(p => {
    const ids = p.target.ids ? new Set(p.target.ids) : null;
    const f = p.target.filter;
    return {
      key: p.id, raw: p.raw, priority: p.priority, ids,
      test: ids ? c => ids.has(c.id) : c => matchFilter(c, f, ctx),
      count: ids ? ids.size : p.target.count || 1,
      weeks: p.placement?.weeks?.length ? new Set(p.placement.weeks) : null,
      days: p.placement?.days?.length ? new Set(p.placement.days) : null,
      apart: !!p.placement?.apart, anyway: !!p.placement?.anyway,
    };
  });
}
