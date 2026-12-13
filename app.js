import { prepare, defaultSettings, generate, alternatives, assemble, buildSlots, creditInstructors, wishReport } from './engine.js';
import * as auth from './auth.js';
import { makeContext, readLine, matchTarget, compileWishes, describeFilter, describePlacement, fmtDate, PRIORITY } from './prefs.js';


// ---------------- page state ----------------
const $ = id => document.getElementById(id);
const DAYS = ['Mon', 'Wed', 'Thu', 'Sat'];
const LENGTHS = [20, 30, 45, 60, 75, 90];
const ZN = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'];
const SHORT = { PZE: 'PZE', PZ: 'PZ', PZMax: 'PZMax', PZR: 'PZR', ProC: 'Pro', FTP: 'FTP', Other: 'Other' };
const TYPE_LABEL = { PZE: 'PZE', PZ: 'PZ', PZMax: 'PZMax', PZR: 'PZR', ProC: 'Pro Cyclist', FTP: 'FTP', Other: 'Other' };
// Shown at the foot of Help, so a designer can tell whether the phone has the newest page (bump with ?v= in index.html).
const PAGE_VERSION = '2026-12-13.2';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
};
let data = null, index = null, S = defaultSettings(9), insOrder = Object.keys(S.instructorShares);
let drafts = [], cur = 0, locks = {}, sel = null;
let excluded = new Set(), moveFrom = null, history = [];
let session = null;                               // the sign-in token, for the wish list's calls

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const first = n => (n || '').split(' ')[0];
const abbr = n => { const w = (n || '').split(' '); return w.length > 1 ? `${w[0]} ${w[1][0]}.` : n; };
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 1800); }

// ---------------- data ----------------
function loadData(json) {
  data = json;
  $('dataStatus').textContent = `${data.classes.length.toLocaleString()} classes · ${data.programs.length} programs · data from ${data.snapshot.slice(0, 10)}`;
  const sel = $('asOf');
  sel.innerHTML = '<option value="">Now (latest data)</option>' +
    data.programs.filter(p => p.weeks >= 6).slice().reverse()
      .map(p => `<option value="${esc(p.slug)}">Re-draft ${esc(p.slug)} (${p.weeks} wk, ${esc(p.start)})</option>`).join('');
  const known = new Set(data.classes.map(c => c.instructor));
  for (const n of known) if (n && !insOrder.includes(n) && !n.includes('&') && n !== 'Multiple Instructors') insOrder.push(n);
  $('emptyState').hidden = true; $('work').hidden = false;
  document.body.classList.remove('gated');
  renderSettings();
  wishCtx = makeContext(data.classes);
  applyReadOnly(); renderEditBar();
  // The program's newest saved design if there is one (read-only until you Start editing); otherwise fresh drafts.
  Promise.all([loadWishes(), refreshPlan()]).finally(async () => {
    if (!(designs.length && await openSaved(designs[0].id, true))) generateNow();
  });
}

// ---------------- sign-in and loading ----------------
// One of the gate panels in #emptyState: loading, signin, denied, error.
function gate(which, msg) {
  for (const k of ['Loading', 'Signin', 'Denied', 'Error']) $('gate' + k).hidden = k.toLowerCase() !== which;
  if (which === 'loading') $('loadingMsg').textContent = msg || 'Loading…';
  if (which === 'error') $('errorMsg').textContent = msg || '';
  $('emptyState').hidden = false; $('work').hidden = true;
  document.body.classList.add('gated');
}
function gateMsg(msg) { $('gateMsg').textContent = msg || ''; $('gateMsg').hidden = !msg; }

let googleReady = false;
function setupGoogle() {   // Google's script loads async; render its button once it's there
  if (googleReady || !window.google?.accounts?.id) return;
  googleReady = true;
  google.accounts.id.initialize({ client_id: auth.GOOGLE_CLIENT, callback: r => signedIn(auth.signInWithGoogle(r.credential)) });
  google.accounts.id.renderButton($('googleBtn'), { theme: 'outline', size: 'large', text: 'signin_with' });
}
function showSignin(msg) {
  gate('signin'); gateMsg(msg);
  $('who').hidden = true; $('signOutBtn').hidden = true; $('dataStatus').textContent = '';
  setupGoogle();
  if (!googleReady) { const t = setInterval(() => { setupGoogle(); if (googleReady) clearInterval(t); }, 200); setTimeout(() => clearInterval(t), 15000); }
}

async function signedIn(sessionPromise) {
  gate('loading', 'Signing in…'); gateMsg('');
  try { start(await sessionPromise); }
  catch (e) { showSignin(e.message); }
}

async function start(token) {
  session = token;
  gate('loading', 'Checking your sign-in…');
  $('signOutBtn').hidden = false;
  try {
    const who = await auth.me(token);
    $('who').textContent = who.name || ''; $('who').hidden = !who.name;
    const { data: json } = await auth.catalog(token, m => gate('loading', m));
    if (!json || !Array.isArray(json.classes) || !Array.isArray(json.programs)) throw new Error('The class data came back in an unexpected shape.');
    loadData(json);
  } catch (e) {
    if (e.status === 401) return showSignin(e.body?.error === 'SIGNIN_EXPIRED' ? 'Your sign-in expired. Please sign in again.' : '');
    if (e.status === 403) {
      $('deniedName').textContent = e.body.name || 'Your account';
      $('deniedId').textContent = e.body.riderId || '';
      $('who').hidden = true;
      return gate('denied');
    }
    gate('error', e instanceof TypeError ? 'Couldn’t reach the server. Check your connection and try again.' : e.message);
  }
}

async function signOut() {
  if (editing && session) { editing = false; await Promise.race([auth.lockOp(session, wishPlan(), 'release').catch(() => {}), new Promise(r => setTimeout(r, 2000))]); }
  auth.signOut(); location.reload();
}
$('signOutBtn').onclick = signOut;
$('deniedOut').onclick = signOut;
$('retryBtn').onclick = () => { const t = auth.loadToken(); t ? start(t) : showSignin(); };
$('discordBtn').onclick = () => auth.discordStart();

// ---------------- settings UI ----------------
function setWeeks(w) {
  const keep = { spinPatterns: S.spinPatterns, partialDataSec: S.partialDataSec, tss: S.tss, newnessHalfLifeMonths: S.newnessHalfLifeMonths, fitVsFresh: S.fitVsFresh, minProgramsBetweenUses: S.minProgramsBetweenUses, instructorShares: S.instructorShares, roles: S.roles };
  S = { ...defaultSettings(w), ...keep, asOf: S.asOf };
  if (w === 6) S.longSaturdays = {};
  locks = {};
}
function renderSettings() {
  $('w6').setAttribute('aria-pressed', S.weeks === 6); $('w9').setAttribute('aria-pressed', S.weeks === 9);
  $('lengths').innerHTML = DAYS.map(d => `<label for="len${d}">${d}<select id="len${d}">${LENGTHS.map(m => `<option ${m === S.lengths[d] ? 'selected' : ''}>${m}</option>`).join('')}</select></label>`).join('');
  DAYS.forEach(d => $('len' + d).onchange = e => { S.lengths[d] = +e.target.value; });
  const longWeeks = S.weeks === 9 ? [6, 7, 8] : [4, 5];
  $('longSat').innerHTML = longWeeks.map(w => `<label for="ls${w}">Sat wk ${w}<select id="ls${w}">${[0, 60, 75, 90].map(m => `<option value="${m}" ${(S.longSaturdays[w] || 0) === m ? 'selected' : ''}>${m ? m : 'as above'}</option>`).join('')}</select></label>`).join('');
  longWeeks.forEach(w => $('ls' + w).onchange = e => { const v = +e.target.value; if (v) S.longSaturdays[w] = v; else delete S.longSaturdays[w]; });
  $('tssEnd').value = S.tss.endurance; $('tssB0').value = S.tss.buildStart; $('tssB1').value = S.tss.buildEnd;
  renderRamp();
  const typeInputs = (el, role, types) => {
    $(el).innerHTML = types.map(t => `<label for="${role}${t}">${TYPE_LABEL[t]}<input type="number" min="0" max="1" step="0.1" id="${role}${t}" value="${S.roles[role][t] ?? 0}"></label>`).join('');
    types.forEach(t => $(role + t).onchange = e => { const v = Math.max(0, Math.min(1, +e.target.value || 0)); if (v) S.roles[role][t] = v; else delete S.roles[role][t]; });
  };
  typeInputs('hardTypes', 'hard', ['PZ', 'ProC', 'PZMax']);
  typeInputs('longTypes', 'long', ['PZE', 'PZ', 'ProC']);
  $('pzrLast').checked = !!S.finalWeekPZR;
  $('easyT').value = Math.round(easyTarget() * 100);
  $('half').value = S.newnessHalfLifeMonths; $('halfV').textContent = S.newnessHalfLifeMonths;
  $('fresh').value = S.fitVsFresh; $('gap').value = S.minProgramsBetweenUses;
  renderInstructors();
  renderSpin();
  applyReadOnly();
}
function renderSpin() {
  const sp = S.spinPatterns || (S.spinPatterns = structuredClone(defaultSettings(9).spinPatterns));
  const names = Object.keys(sp).filter(n => n !== 'default');
  const row = (n, label) => `<span>${esc(label)}</span>
    <input type="number" min="5" max="120" step="5" aria-label="${esc(label)} effort seconds" data-spin="${esc(n)}" data-k="0" value="${sp[n][0]}">
    <input type="number" min="0" max="120" step="5" aria-label="${esc(label)} recovery seconds" data-spin="${esc(n)}" data-k="1" value="${sp[n][1]}">
    ${n === 'default' ? '<span></span>' : `<button type="button" data-spindel="${esc(n)}" aria-label="Remove ${esc(label)}">×</button>`}`;
  $('spinTable').innerHTML = '<span class="hd">Instructor</span><span class="hd">Effort</span><span class="hd">Recovery</span><span></span>' +
    names.map(n => row(n, n)).join('') + row('default', 'Everyone else');
  const others = insOrder.filter(n => !sp[n]);
  $('spinAdd').innerHTML = '<option value="">Add an instructor…</option>' + others.map(n => `<option>${esc(n)}</option>`).join('');
}
// Zone totals depend on the spin-up patterns, so re-score the current drafts in place when they change.
function refreshZones() {
  if (!data || !drafts.length) return;
  index = prepare(structuredClone(data), effective());
  drafts = drafts.map(d => { const nd = assemble(index, effective(), idsOf(d), Object.keys(locks), { wishes: compiled() }); nd.sharedWithA = d.sharedWithA; nd.asRun = d.asRun; return nd; });
  renderAll();
}
$('spinTable').addEventListener('change', e => {
  const n = e.target.dataset.spin; if (!n) return;
  S.spinPatterns[n][+e.target.dataset.k] = Math.max(0, +e.target.value || 0);
  refreshZones();
});
$('spinTable').addEventListener('click', e => {
  const n = e.target.dataset.spindel; if (!n) return;
  delete S.spinPatterns[n]; renderSpin(); refreshZones();
});
$('spinAdd').addEventListener('change', e => {
  const n = e.target.value; if (!n) return;
  S.spinPatterns[n] = S.spinPatterns.default.slice(); renderSpin(); refreshZones();
});
function renderRamp() {
  const t = buildSlots(S).filter(x => x.day === 'Mon').map(x => Math.round(x.weekTarget));
  $('ramp').textContent = 'By week: ' + t.join(' · ');
}
['tssEnd', 'tssB0', 'tssB1'].forEach((id, k) => $(id).addEventListener('change', e => {
  S.tss[['endurance', 'buildStart', 'buildEnd'][k]] = +e.target.value; renderRamp();
}));
$('easyT').addEventListener('change', e => { S.easyTarget = Math.max(0.5, Math.min(0.95, (+e.target.value || 80) / 100)); if (drafts.length) renderSummary(); });
$('half').addEventListener('input', e => { S.newnessHalfLifeMonths = +e.target.value; $('halfV').textContent = e.target.value; });
$('fresh').addEventListener('input', e => { S.fitVsFresh = +e.target.value; });
$('gap').addEventListener('change', e => { S.minProgramsBetweenUses = Math.max(0, +e.target.value || 0); });
$('pzrLast').addEventListener('change', e => { S.finalWeekPZR = e.target.checked; });
$('w6').onclick = () => { setWeeks(6); renderSettings(); };
$('w9').onclick = () => { setWeeks(9); renderSettings(); };
$('asOf').addEventListener('change', e => {
  const p = data.programs.find(x => x.slug === e.target.value);
  if (p && p.weeks !== S.weeks) setWeeks(p.weeks === 6 ? 6 : 9);
  S.asOf = p ? p.start : null; locks = {};
  renderSettings();
});

function renderInstructors() {
  const total = insOrder.reduce((a, n) => a + (S.instructorShares[n] || 0), 0);
  $('insList').innerHTML = insOrder.map((n, i) => `
    <div class="ins-row">
      <span>${i + 1}. ${esc(n)}</span>
      <input type="number" min="0" max="100" step="1" aria-label="${esc(n)} share %" data-n="${esc(n)}" value="${Math.round((S.instructorShares[n] || 0) * 1000) / 10}">
      <button type="button" data-up="${i}" aria-label="Move ${esc(n)} up" ${i ? '' : 'disabled'}>↑</button>
      <button type="button" data-down="${i}" aria-label="Move ${esc(n)} down" ${i < insOrder.length - 1 ? '' : 'disabled'}>↓</button>
    </div>`).join('');
  $('shareSum').textContent = `Shares add up to ${Math.round(total * 100)}%` + (Math.abs(total - 1) > 0.02 ? ' (they don’t need to be exactly 100%)' : '');
}
$('insList').addEventListener('change', e => {
  const n = e.target.dataset.n; if (!n) return;
  const v = Math.max(0, +e.target.value || 0) / 100;
  if (v) S.instructorShares[n] = v; else delete S.instructorShares[n];
  renderInstructors();
});
$('insList').addEventListener('click', e => {
  const up = e.target.dataset.up, down = e.target.dataset.down;
  const i = up != null ? +up : down != null ? +down : null; if (i == null) return;
  const j = up != null ? i - 1 : i + 1;
  [insOrder[i], insOrder[j]] = [insOrder[j], insOrder[i]];
  renderInstructors();
});
// Targets = each instructor's share of PZ-family minutes published in the 6 months before the design date.
$('sharesRecent').onclick = () => {
  if (!data) return;
  creditInstructors(data.classes);
  const ref = Date.parse((S.asOf || data.snapshot).slice(0, 10)), from = ref - 183 * 864e5;
  const ok = new Set(['PZE', 'PZ', 'PZMax', 'PZR', 'ProC']), mins = {};
  let tot = 0;
  for (const c of data.classes) {
    const t = Date.parse(c.aired);
    if (t < from || t >= ref || !ok.has(c.type)) continue;
    for (const [nm, f] of c._credit) mins[nm] = (mins[nm] || 0) + c.min * f;
    tot += c.min;
  }
  if (!tot) { toast('No classes in that window'); return; }
  S.instructorShares = {};
  for (const [nm, m] of Object.entries(mins)) S.instructorShares[nm] = m / tot;
  insOrder.sort((a, b) => (S.instructorShares[b] || 0) - (S.instructorShares[a] || 0));
  for (const nm of Object.keys(mins)) if (!insOrder.includes(nm)) insOrder.push(nm);
  renderInstructors();
  toast(`Targets set from ${Math.round(tot / 60)} hours of classes`);
};
$('sharesFromOrder').onclick = () => {
  // Each rank gets 80% of the share above it, over the instructors who currently have a share.
  const active = insOrder.filter(n => S.instructorShares[n] > 0);
  const w = active.map((n, i) => Math.pow(0.8, i)), sum = w.reduce((a, b) => a + b, 0);
  S.instructorShares = {};
  active.forEach((n, i) => S.instructorShares[n] = w[i] / sum);
  renderInstructors();
};

// ---------------- generate ----------------
function effective() { return structuredClone(S); }
function generateNow(keepLocks = false) {
  if (!data) return;
  $('main').classList.add('busy'); $('genBtn').disabled = true; $('genBtn').textContent = 'Drafting…';
  setTimeout(() => {
    const s = effective();
    index = prepare(structuredClone(data), s);
    if (drafts.length) snapshot();
    const lk = keepLocks ? locks : (locks = {}, {});
    drafts = generate(index, s, { count: 3, locks: lk, exclude: excluded, wishes: compiled(), seeds: keepLocks ? [Date.now() % 9973, 31, 47].map((x, i) => x + i * 101) : [11, 23, 37] });
    const run = asRunDraft(s); if (run) drafts.push(run);
    cur = 0; sel = null; moveFrom = null; wishStale = false;
    $('main').classList.remove('busy'); $('genBtn').disabled = false; $('genBtn').textContent = 'Generate 3 drafts';
    closePops();
    renderAll();
  }, 30);
}
$('genBtn').onclick = () => canEdit() && generateNow(false);
$('regen').onclick = () => canEdit() && generateNow(true);

// With Design as of a past Program: one more tab holding the classes the designers actually ran, in its slots
// (week and day; by order within the week if the days differ), scored like a draft, so it can be compared.
function asRunDraft(s) {
  const real = s.asOf && data.programs.find(p => p.start === s.asOf);
  if (!real) return null;
  const slots = buildSlots(s);
  const byWeek = new Map();
  for (const r of real.rides) (byWeek.get(r.week) || byWeek.set(r.week, []).get(r.week)).push(r);
  const ids = slots.map(slot => {
    const wk = byWeek.get(slot.week) || [];
    const r = wk.find(x => x.day === slot.day) || (wk.some(x => DAYS.includes(x.day)) ? null : wk[slots.filter(x => x.week === slot.week).indexOf(slot)]);
    return r && r.id || null;
  });
  if (!ids.some(Boolean)) return null;
  const d = assemble(index, s, ids, [], { wishes: compiled() });
  d.asRun = real.slug;
  return d;
}

// ---------------- render ----------------
function renderAll() { renderTabs(); renderSummary(); renderGrid(); renderDetail(); renderExcluded(); renderWishes(); $('undoBtn').disabled = !history.length; }
function renderTabs() {
  $('draftTabs').innerHTML = drafts.map((d, i) => `
    <button type="button" class="tab" aria-pressed="${i === cur}" data-i="${i}">
      ${d.asRun ? `<b>As run</b><span class="num">${esc(d.asRun)} · ${Math.round(d.objective)} pts</span>` : `<b>Draft ${'ABC'[i]}</b><span class="num">${Math.round(d.objective)} pts</span>
      ${i ? `<span class="small muted"> · shares ${d.sharedWithA ?? '–'} with A</span>` : ''}`}
    </button>`).join('') + '<button type="button" class="hq" data-help="h-quick" aria-label="Help with the three drafts" title="Help with the three drafts">?</button>';
}
$('draftTabs').addEventListener('click', e => {
  const b = e.target.closest('.tab'); if (!b) return;
  cur = +b.dataset.i; sel = null; renderAll();
});

function renderSummary() {
  const d = drafts[cur];
  // TSS chart: target as an outline bar, draft as a filled bar, per week.
  const W = chartWidth('tssChart'), H = 150, pad = 30, n = d.weekTss.length;
  const max = Math.max(...d.weekTss.map(w => Math.max(w.target, w.actual))) * 1.1;
  const y = v => H - pad - (v / max) * (H - pad - 26), bw = (W - pad) / n;
  const ticks = [0, 100, 200, 300].filter(t => t <= max);
  let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Weekly TSS target vs draft">`;
  svg += ticks.map(t => `<line x1="${pad}" x2="${W}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)"/><text x="${pad - 4}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('');
  d.weekTss.forEach((w, i) => {
    const x = pad + i * bw + bw * 0.18, bwi = bw * 0.64;
    const off = Math.abs(w.actual - w.target) > 12;
    svg += `<rect x="${x}" y="${y(w.actual)}" width="${bwi}" height="${y(0) - y(w.actual)}" rx="3" fill="var(--accent)" opacity=".85"/>`;
    svg += `<line x1="${x - 3}" x2="${x + bwi + 3}" y1="${y(w.target)}" y2="${y(w.target)}" stroke="var(--ink)" stroke-width="2"/>`;
    svg += `<text x="${x + bwi / 2}" y="${y(w.actual) - 4 - (w.actual > w.target - 4 && w.actual < w.target + 14 ? 10 : 0)}" text-anchor="middle" style="fill:${off ? 'var(--warn)' : 'var(--ink)'};font-weight:600">${w.actual}</text>`;
    svg += `<text x="${x + bwi / 2}" y="${H - 8}" text-anchor="middle">W${w.week}</text>`;
  });
  svg += `</svg><div class="small muted">Bars: draft TSS. Black line: target.</div>`;
  $('tssChart').innerHTML = svg;
  $('zoneChart').innerHTML = zoneChart(d);

  const im = d.instructorMinutes || {}, tm = d.totalMinutes || 1;
  const names = new Set([...Object.keys(im), ...Object.keys(S.instructorShares)]);
  $('insChips').innerHTML = [...names].map(nm => ({ nm, got: (im[nm] || 0) / tm, t: S.instructorShares[nm] || 0 }))
    .filter(x => x.got > 0 || x.t >= 0.01).sort((a, b) => b.t - a.t || b.got - a.got)
    .map(x => `<span class="it ${Math.abs(x.got - x.t) * tm >= 90 ? 'off' : ''}" title="${esc(x.nm)}: ${Math.round((im[x.nm] || 0))} of ${tm} min"><b>${esc(first(x.nm))}</b> <span class="num">${Math.round(x.got * 100)}% / ${Math.round(x.t * 100)}%</span></span>`).join(' ');
  $('warnings').innerHTML = d.warnings.map(w => `<li>${esc(w)}</li>`).join('');
  const real = S.asOf && data.programs.find(p => p.start === S.asOf);
  if (real && !d.asRun) {
    const ids = new Set(real.rides.map(r => r.id));
    const same = d.picks.filter(p => p && ids.has(p.id)).length;
    $('compare').textContent = `${same} of ${d.picks.length} classes match what the designers picked for ${real.slug}.`;
  } else $('compare').textContent = '';
}

// Stacked minutes per zone for each week: Z7 at the bottom, Z1+Z2 together on top, easy % above.
function zoneChart(d) {
  const weeks = d.weekTss.map(w => w.week);
  const mins = weeks.map(w => weekZoneMinutes(d, w));
  // Bands bottom to top: Z7..Z3, then Z1+Z2.
  const bands = [[6, 'Z7', 'z7'], [5, 'Z6', 'z6'], [4, 'Z5', 'z5'], [3, 'Z4', 'z4'], [2, 'Z3', 'z3'], [-1, 'Z1–2', 'z2']];
  const val = (z, k) => k === -1 ? z[0] + z[1] : z[k];
  const W = chartWidth('zoneChart'), H = 200, pad = 30, top = 22, n = weeks.length, bw = (W - pad) / n;
  const totals = mins.map(z => z.reduce((a, b) => a + b, 0));
  const nts = weeks.map(w => weekNoTarget(d, w));
  const max = Math.max(60, Math.ceil(Math.max(...totals.map((t, i) => t + nts[i])) / 60) * 60);
  const y = v => H - 22 - (v / max) * (H - 22 - top);
  let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Minutes in each zone by week, with the share of time in Z1 and Z2">`;
  for (let t = 0; t <= max; t += 60) svg += `<line x1="${pad}" x2="${W}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)"/><text x="${pad - 4}" y="${y(t) + 4}" text-anchor="end">${t}</text>`;
  mins.forEach((z, i) => {
    const x = pad + i * bw + bw * 0.18, w = bw * 0.64;
    let acc = 0, easySeg = null;
    const tip = [`Week ${weeks[i]} · ${Math.round(totals[i] + nts[i])} min`, ...z.map((m, k) => `Z${k + 1}: ${Math.round(m)} min`)];
    if (nts[i] >= 0.5) tip.push(`No target: ${Math.round(nts[i])} min`);
    for (const [k, , cls] of bands) {
      const v = val(z, k); if (v <= 0) continue;
      const y0 = y(acc), y1 = y(acc + v), h = y0 - y1 - (acc > 0 ? 2 : 0); // 2px gap between segments
      if (h > 0.5) svg += `<rect x="${x}" y="${y1}" width="${w}" height="${h}" class="${cls}" style="fill:var(--${cls})"/>`;
      if (k === -1) easySeg = { top: y1, h };
      acc += v;
    }
    if (nts[i] >= 0.5) { const y0 = y(acc), y1 = y(acc + nts[i]), h = y0 - y1 - 2; if (h > 0.5) svg += `<rect x="${x}" y="${y1}" width="${w}" height="${h}" style="fill:var(--nt)"/>`; acc += nts[i]; }
    const easy = totals[i] ? Math.round((z[0] + z[1]) / totals[i] * 100) : 0;
    tip.push(`Z1+Z2: ${easy}% of the week`);
    const add = extraEasy(z, totals[i]);
    tip.push(add > 0 ? `Add ${add} min of Z1–Z2 riding to reach ${Math.round(easyTarget() * 100)}%` : `Already at ${Math.round(easyTarget() * 100)}% or more`);
    // The % sits inside the Z1–2 segment; if that segment is too short to hold it, it goes just above.
    if (easySeg && easySeg.h >= 16) svg += `<text x="${x + w / 2}" y="${easySeg.top + easySeg.h / 2 + 4}" text-anchor="middle" style="fill:var(--on-zone);font-weight:700">${easy}%</text>`;
    else svg += `<text x="${x + w / 2}" y="${y(acc) - 5}" text-anchor="middle" style="fill:var(--ink);font-weight:600">${easy}%</text>`;
    svg += `<text x="${x + w / 2}" y="${H - 6}" text-anchor="middle">W${weeks[i]}</text>`;
    svg += `<rect x="${pad + i * bw}" y="${top - 18}" width="${bw}" height="${H - top}" fill="transparent"><title>${tip.join('\n')}</title></rect>`;
  });
  svg += '</svg>';
  const legend = bands.slice().reverse().map(([, label, cls]) => `<span class="lg"><i class="${cls}"></i>${label}</span>`).join('');
  const adds = mins.map((z, i) => extraEasy(z, totals[i]));
  const avg = Math.round(adds.reduce((a, b) => a + b, 0) / adds.length);
  return svg + `<div class="small muted legend">${legend}${nts.some(v => v >= 0.5) ? '<span class="lg"><i class="nt"></i>No target</span>' : ''}<span>· % = share of the week in Z1+Z2</span></div>` +
    `<p class="small" style="margin:8px 0 0">To reach ${Math.round(easyTarget() * 100)}% Z1+Z2, riders add about <b class="num">${avg} min</b> of Z1–Z2 riding per week on top of the program (${Math.min(...adds)}–${Math.max(...adds)} min depending on the week).</p>`;
}

// Extra easy minutes E so that (easy + E) / (total + E) reaches the target share.
function easyTarget() { return S.easyTarget ?? 0.8; }
function extraEasy(z, total) {
  const t = easyTarget(), easy = z[0] + z[1];
  return Math.max(0, Math.round((t * total - easy) / (1 - t)));
}
function weekZoneMinutes(d, w) {
  const z = [0, 0, 0, 0, 0, 0, 0];
  d.picks.forEach((p, i) => { if (p && p.zoneSec && d.slots[i].week === w) p.zoneSec.forEach((s, k) => z[k] += s / 60); });
  return z;
}
function weekNoTarget(d, w) {
  return d.picks.reduce((a, p, i) => a + (p && d.slots[i].week === w ? (p.noTarget || 0) / 60 : 0), 0);
}

function chartWidth(id) { return Math.max(300, Math.round($(id).clientWidth || 600)); }
let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (drafts.length) renderSummary(); }, 150); });

function zbar(z, big, nt = 0) {
  if (!z) return '<div class="zbar"></div>';
  const tot = (z.reduce((a, b) => a + b, 0) + nt) || 1;
  return `<div class="zbar ${big ? 'big' : ''}" aria-hidden="true">${z.map((s, i) => s ? `<i class="z${i + 1}" style="flex-grow:${s}" title="${ZN[i]} ${Math.round(s / tot * 100)}%"></i>` : '').join('')}${nt ? `<i class="nt" style="flex-grow:${nt}" title="No target ${Math.round(nt / tot * 100)}%"></i>` : ''}</div>`;
}

// Grid tiles show Details (type, TSS, zone bar) or Graphs (a mini zone profile); remembered per browser.
// In Graphs, each graph fills its tile (default) or all share one time scale ("To scale"); also remembered.
let tileView = store.get('rpzd-tileView') === 'graphs' ? 'graphs' : 'details';
let tileScale = store.get('rpzd-tileScale') === 'common' ? 'common' : 'fill';
function renderViewToggle() {
  $('viewDetails').setAttribute('aria-pressed', tileView === 'details');
  $('viewGraphs').setAttribute('aria-pressed', tileView === 'graphs');
  $('scaleFill').setAttribute('aria-pressed', tileScale === 'fill');
  $('scaleCommon').setAttribute('aria-pressed', tileScale === 'common');
  $('scaleToggle').hidden = tileView !== 'graphs';
}
function setTileView(v) {
  if (v === tileView) return;
  tileView = v; store.set('rpzd-tileView', v);
  renderViewToggle(); if (drafts.length) renderGrid();   // redraws from the drafts in memory: nothing fetched
}
function setTileScale(v) {
  if (v === tileScale) return;
  tileScale = v; store.set('rpzd-tileScale', v);
  renderViewToggle(); if (drafts.length) renderGrid();
}
$('viewDetails').onclick = () => setTileView('details');
$('viewGraphs').onclick = () => setTileView('graphs');
$('scaleFill').onclick = () => setTileScale('fill');
$('scaleCommon').onclick = () => setTileScale('common');
renderViewToggle();

function renderGrid() {
  const d = drafts[cur];
  const weeks = [...new Set(d.slots.map(x => x.week))];
  const graphs = tileView === 'graphs';
  const span = graphs && tileScale === 'common' ? d.picks.reduce((m, p) => p ? Math.max(m, profileEnd(p)) : m, 60) : 0;   // the program's longest ride
  $('grid').classList.toggle('graphs', graphs);
  const canDrag = editing && matchMedia('(pointer: fine)').matches && moveFrom == null;
  $('moveBar').hidden = moveFrom == null;
  if (moveFrom != null) $('moveMsg').textContent = `Choose where week ${d.slots[moveFrom].week} ${d.slots[moveFrom].day}'s ride goes. The two swap places.`;
  let h = `<thead><tr><th class="wk">Week<button type="button" class="hq" data-help="h-grid" aria-label="Help with reading the grid" title="Help with reading the grid">?</button></th>${DAYS.map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody>`;
  for (const w of weeks) {
    const wt = d.weekTss[w - 1];
    const kind = S.enduranceWeeks.includes(w) ? 'Endurance' : 'Build';
    h += `<tr><td class="wk"><div class="wkhead">W${w}<span><span class="kind">${kind} · </span><span class="num">${wt.actual}/${wt.target}</span></span></div></td>`;
    d.slots.forEach((slot, i) => {
      if (slot.week !== w) return;
      const p = d.picks[i];
      const mv = moveFrom != null ? (i === moveFrom ? ' moving' : ` target${fitsMove(d, moveFrom, i) ? ' fit' : ''}`) : '';
      if (!p) { h += `<td><button type="button" class="cell empty-slot${mv}" data-i="${i}" aria-pressed="${sel === i}"><span class="plus">+ Choose a ride</span><span class="small">${slot.min}m</span></button></td>`; return; }
      const mm = mismatch(p, slot);
      h += `<td draggable="${canDrag}"><button type="button" class="cell${mm.length ? ' mismatch' : ''}${mv}" data-i="${i}" aria-pressed="${sel === i}"${mm.length ? ` title="${esc(mm.join('; '))}"` : ''}>
        
        <span class="top"><span class="ins" title="${esc(p.instructor)}"><span class="full">${esc(first(p.instructor))}</span><span class="short">${esc(first(p.instructor))}</span></span><span class="badges">${p.partial ? `<span class="partial" title="Partial zone data: ${Math.round(p.noTarget / 60)} min without targets">◐</span>` : ''}${locks[slot.key] ? '<span class="lock" title="Locked">🔒</span>' : ''}${graphs ? `<span class="num glen">${p.min}m</span>` : ''}${p.wished ? '<span class="wishmark" title="On the wish list">★</span>' : ''}${usesBadge(p)}</span></span>
        ${graphs ? tileGraph(p, span || profileEnd(p)) : `<span class="meta"><span class="type t-${p.type}" title="${TYPE_LABEL[p.type]}">${SHORT[p.type]}</span><span class="num">${p.min}m</span><span class="num tss">TSS ${p.tss}</span></span>
        ${zbar(p.zoneSec, false, p.noTarget)}`}
      </button></td>`;
    });
    h += '</tr>';
  }
  $('grid').innerHTML = h + '</tbody>';
}
$('grid').addEventListener('click', e => {
  const b = e.target.closest('.cell'); if (!b) return;
  const i = +b.dataset.i;
  if (moveFrom != null) { if (i === moveFrom) cancelMove(); else swapSlots(moveFrom, i); return; }
  sel = i; renderGrid(); renderDetail();
});

// Drag one tile onto another to swap them (mouse and trackpad).
let dragFrom = null;
$('grid').addEventListener('dragstart', e => {
  if (!editing) { e.preventDefault(); return; }
  const b = e.target.closest('td')?.querySelector('.cell'); if (!b) return;
  dragFrom = +b.dataset.i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragFrom));
  b.classList.add('moving');
});
$('grid').addEventListener('dragover', e => {
  const b = e.target.closest('.cell'); if (!b || dragFrom == null) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.droptarget').forEach(x => x !== b && x.classList.remove('droptarget'));
  if (+b.dataset.i !== dragFrom) b.classList.add('droptarget');
});
$('grid').addEventListener('drop', e => {
  const b = e.target.closest('.cell'); if (!b || dragFrom == null) return;
  e.preventDefault();
  const to = +b.dataset.i, from = dragFrom; dragFrom = null;
  if (to !== from) swapSlots(from, to); else renderGrid();
});
$('grid').addEventListener('dragend', () => { dragFrom = null; document.querySelectorAll('.droptarget, .moving').forEach(x => x.classList.remove('droptarget', 'moving')); });

// What doesn't fit about a ride in a slot (length or type), for the amber flag.
function mismatch(p, slot) {
  const r = [];
  if (p.min !== slot.min) r.push(`${p.min} min in a ${slot.min} min slot`);
  if (!slot.types[p.type]) r.push(`${TYPE_LABEL[p.type]} isn't planned for this slot`);
  return r;
}
function fitsMove(d, from, to) {
  const p = d.picks[from]; return p ? mismatch(p, d.slots[to]).length === 0 : true;
}
function idsOf(d) { return d.picks.map(p => p && p.id); }
function lockSlot(d, i, id) { const k = d.slots[i].key; if (id) locks[k] = id; else delete locks[k]; }

// ---------- edits: every change takes a snapshot first, so Undo can step back ----------
function snapshot() {
  history.push({ drafts: drafts.slice(), cur, sel, locks: { ...locks }, excluded: [...excluded] });
  if (history.length > 40) history.shift();
}
function undo() {
  const h = history.pop(); if (!h) return;
  drafts = h.drafts; cur = h.cur; sel = h.sel; locks = h.locks; excluded = new Set(h.excluded); moveFrom = null;
  hideActToast(); renderAll(); toast('Undone');
}
function swapSlots(a, b) {
  const d = drafts[cur], ids = idsOf(d);
  snapshot();
  [ids[a], ids[b]] = [ids[b], ids[a]];
  lockSlot(d, a, ids[a]); lockSlot(d, b, ids[b]);   // moved rides stay where you put them
  moveFrom = null; sel = null;
  rebuild(ids);
  const t = d.slots[b];
  actToast(`Moved to week ${t.week} ${t.day}`);
}
function removeAt(i) {
  const d = drafts[cur], ids = idsOf(d), p = d.picks[i]; if (!p) return;
  snapshot();
  ids[i] = null; lockSlot(d, i, null); excluded.add(p.id);
  rebuild(ids);
  actToast(`Removed ${first(p.instructor)} · ${p.min} min ${TYPE_LABEL[p.type]}`);
}
function startMove(i) {
  moveFrom = i; sel = null;
  renderGrid(); renderDetail();
  $('moveBar').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function cancelMove() { moveFrom = null; renderGrid(); }
$('moveCancel').onclick = cancelMove;
$('undoBtn').onclick = () => canEdit() && undo();

function actToast(msg) {
  const t = $('actToast'); $('actMsg').textContent = msg; t.classList.add('show');
  clearTimeout(actToast.h); actToast.h = setTimeout(hideActToast, 6000);
}
function hideActToast() { $('actToast').classList.remove('show'); }
$('actBtn').onclick = undo;

function renderExcluded() {
  const el = $('excludedList');
  if (!excluded.size) { el.innerHTML = '<span class="small muted">None yet.</span>'; return; }
  el.innerHTML = [...excluded].map(id => {
    const c = index && index.byId.get(id);
    const label = c ? `${first(c.instructor)} · ${c.min} min · ${c.title.replace(/^\d+ min /, '')}` : id;
    return `<div class="excl-row"><span>${esc(label)}</span><button type="button" data-restore="${esc(id)}">Restore</button></div>`;
  }).join('');
}
$('excludedList').addEventListener('click', e => {
  const id = e.target.dataset.restore; if (!id || !canEdit()) return;
  snapshot(); excluded.delete(id); renderAll(); toast('Restored');
});

document.addEventListener('keydown', e => {
  if (e.target.closest('input, select, textarea, dialog') || !editing) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
  if (e.key === 'Escape' && moveFrom != null) { cancelMove(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && sel != null && drafts.length) { e.preventDefault(); removeAt(sel); }
});

// Class profile: each zone-target segment drawn as a bar up to its zone, over time (like Sourdough's graphs).
// Shared by the details panel and the grid's Graphs view: the same catalog data (seg, spin) and zone colors.
// A class's length in seconds, taking a segment that runs past the stated length into account.
function profileEnd(p) {
  let end = p.min * 60;
  if (p.seg) for (let i = 1; i < p.seg.length; i += 3) end = Math.max(end, p.seg[i] + 1);
  return end;
}
// The zone bars: X(t) maps seconds to x, top(z) the top of zone z's band, bandH one band's height.
// Lighter bars are the engine's estimated spin-ups and cool-down. titles: hover text per bar (details panel only).
function zoneBars(p, X, top, bandH, titles) {
  const mmss = t => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  const bar = (a, b, z, extra, title) => {
    const xa = X(a), w = Math.max(1, X(b + 1) - xa);
    return `<rect x="${xa.toFixed(1)}" y="${top(z).toFixed(1)}" width="${w.toFixed(1)}" height="${(z * bandH).toFixed(1)}" style="fill:var(--z${z})"${extra}>${titles ? `<title>${title}</title>` : ''}</rect>`;
  };
  let g = '';
  for (let i = 0; i < p.seg.length; i += 3) { const a = p.seg[i], b = p.seg[i + 1], z = p.seg[i + 2]; g += bar(a, b, z, '', `Z${z} · ${mmss(a)}–${mmss(b + 1)}`); }
  for (const [a, b, z] of p.spin || []) g += bar(a, b, z, ' opacity="0.45"', `Estimated Z${z} (${z === 1 ? 'recovery or cool-down' : 'spin-up'})`);
  return g;
}
function profileGraph(p, W) {
  if (!p.seg) return data && data.version >= 2
    ? '<p class="small muted">No zone targets for this class.</p>'
    : '<p class="small muted">Load the updated designer-data.json to see the class graph here.</p>';
  // Same proportions as Sourdough's 1120×540 graphs; drawn at the panel's own width so labels stay readable.
  const H = Math.round(W * 540 / 1120), x0 = 26, x1 = W - 6, y0 = 6, y1 = H - 22, bandH = (y1 - y0) / 7;
  const end = profileEnd(p);
  const X = t => x0 + (t / end) * (x1 - x0);
  const bandTop = z => y1 - z * bandH;
  let g = `<svg class="profile" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Zone targets over the class">`;
  for (let z = 1; z <= 7; z++) {
    g += `<rect x="${x0}" y="${bandTop(z)}" width="${x1 - x0}" height="${bandH}" fill="${z % 2 ? 'var(--bg)' : 'transparent'}"/>`;
    g += `<text x="${x0 - 6}" y="${bandTop(z) + bandH / 2 + 4}" text-anchor="end">Z${z}</text>`;
  }
  g += zoneBars(p, X, bandTop, bandH, true);
  for (let m = 0; m * 60 <= end; m += 5) g += `<line x1="${X(m * 60)}" x2="${X(m * 60)}" y1="${y1}" y2="${y1 + 4}" stroke="var(--muted)"/><text x="${X(m * 60)}" y="${H - 8}" text-anchor="middle">${m}</text>`;
  g += `<line x1="${x0}" x2="${x1}" y1="${y1}" y2="${y1}" stroke="var(--line)"/></svg>`;
  return g + `<div class="small muted">Zone targets by minute, from Sourdough's data.${p.spin && p.spin.length ? ' Lighter bars are estimated spin-ups and cool-down.' : ''}</div>`;
}
// The grid's Graphs view: a mini profile per tile, span = seconds across the tile. Fill: the ride's own length, so
// every graph uses the whole tile. To scale: the program's longest ride for every tile, each graph from the left
// edge, so a 45 draws shorter than a 90 (the viewBox is stretched to the tile and all tiles are one width).
// The height is always Z1–Z7, so shapes compare at a glance.
const TILE_W = 1000, TILE_H = 70;
function tileGraph(p, span) {
  if (!p.seg) return '<span class="tgraph none">No profile</span>';
  const bandH = TILE_H / 7, X = t => (t / span) * TILE_W, top = z => TILE_H - z * bandH;
  let g = `<svg class="tgraph" viewBox="0 0 ${TILE_W} ${TILE_H}" preserveAspectRatio="none" role="img" aria-label="Zone profile, ${p.min} min">`;
  for (let z = 1; z <= 7; z += 2) g += `<rect x="0" y="${top(z).toFixed(1)}" width="${TILE_W}" height="${bandH.toFixed(1)}" fill="var(--bg)"/>`;
  return g + zoneBars(p, X, top, bandH, false) + '</svg>';
}

// Count of prior programs that used this class; nothing shown for a class never used.
function usesBadge(p) {
  if (!p.uses) return '';
  const t = `Used in ${p.uses} prior program${p.uses > 1 ? 's' : ''}${p.lastUsed ? `, last ${p.lastUsed}` : ''}`;
  return `<span class="uses num" title="${esc(t)}" aria-label="${esc(t)}" data-uses="${esc(t)}">${p.uses}</span>`;
}
// Tapping a reuse badge shows its "Used in … last rpz-NN" in a small popup by the badge (phones show no hover
// tooltips). The tap doesn't select the tile; a tap anywhere else, scrolling or Esc closes it.
function hideUsesPop() { $('usesPop').hidden = true; }
// Found by the tap's position, not e.target: Safari may report a tap inside a <button> as on the button itself,
// and a fingertip easily lands just outside a 13px badge (USES_SLOP px around it counts).
const USES_SLOP = 10;
function usesBadgeAt(e) {
  const direct = e.target.closest && e.target.closest('.uses[data-uses]');
  if (direct) return direct;
  const box = e.target.closest && e.target.closest('.cell, .alt');
  if (!box || !Number.isFinite(e.clientX)) return null;
  return [...box.querySelectorAll('.uses[data-uses]')].find(b => {
    const r = b.getBoundingClientRect();
    return e.clientX >= r.left - USES_SLOP && e.clientX <= r.right + USES_SLOP && e.clientY >= r.top - USES_SLOP && e.clientY <= r.bottom + USES_SLOP;
  }) || null;
}
document.addEventListener('click', e => {
  const b = usesBadgeAt(e);
  if (!b || moveFrom != null || !$('usesPop').hidden && $('usesPop').dataset.for === b.dataset.uses + b.getBoundingClientRect().top) { hideUsesPop(); return; }
  e.preventDefault(); e.stopPropagation();
  const pop = $('usesPop'), r = b.getBoundingClientRect();
  pop.textContent = b.dataset.uses; pop.hidden = false; pop.dataset.for = b.dataset.uses + r.top;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const left = Math.max(6, Math.min(window.innerWidth - w - 6, r.left + r.width / 2 - w / 2));
  const below = r.bottom + 6 + h < window.innerHeight;
  pop.style.left = left + 'px'; pop.style.top = (below ? r.bottom + 6 : r.top - h - 6) + 'px';
}, true);
window.addEventListener('scroll', hideUsesPop, true);
window.addEventListener('resize', hideUsesPop);
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideUsesPop(); });

function reasonList(rs) {
  return `<ul class="reasons">${rs.map(r => `<li class="${r.startsWith('+') ? 'plus' : 'minus'}">${esc(r.slice(2))}</li>`).join('')}</ul>`;
}
function renderDetail() {
  const el = $('detail');
  const d = drafts[cur];
  if (sel == null || !d) { el.classList.remove('open'); el.innerHTML = '<p class="muted small">Select a ride in the grid to see its score, reasons and alternatives.<button type="button" class="hq" data-help="h-detail" aria-label="Help" title="Help">?</button></p>'; return; }
  const slot = d.slots[sel], p = d.picks[sel], locked = !!locks[slot.key];
  const alts = alternatives(index, effective(), d, slot.key, 10, excluded, { wishes: compiled() });
  const mm = p ? mismatch(p, slot) : [];
  const panelW = el.clientWidth || Math.min(window.innerWidth, 700);
  const graphWidth = Math.max(260, Math.round(panelW - 30));
  const parts = p ? [['Length', p.parts.length], ['TSS fit', p.parts.tss], ['Type', p.parts.type], ['Newness', p.parts.newness], ['Freshness', p.parts.fresh]] : [];
  el.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <h2>Week ${slot.week} · ${slot.day}<button type="button" class="hq" data-help="h-detail" aria-label="Help with ride details" title="Help with ride details">?</button></h2>
      <button type="button" class="btn close-sheet" id="closeDetail">Close</button>
    </div>
    <div class="small muted">Slot: ${slot.min} min · ${Object.keys(slot.types).map(t => TYPE_LABEL[t]).join(' / ')} · target TSS ${Math.round(slot.tssTarget)}</div>
    ${p ? `
      <div>
        <div style="font-weight:600">${esc(p.title)}</div>
        <div class="small muted">${esc(p.instructor)} · aired ${esc(p.aired)} · TSS ${p.tss} · score ${p.score} · ${p.uses ? `used in ${p.uses} prior program${p.uses > 1 ? 's' : ''} (last ${esc(p.lastUsed)})` : 'never used in a program'}</div>
      </div>
      ${p.partial ? `<div class="warnline">◐ Partial zone data: ${Math.round(p.noTarget / 60)} min of this class has no targets in Sourdough's data.</div>` : ''}
      ${zbar(p.zoneSec, true, p.noTarget)}
      ${profileGraph(p, graphWidth)}
      <div class="small muted num">${p.zoneSec ? p.zoneSec.map((s, i) => s ? `${ZN[i]} ${Math.round(s / 60)}′` : '').filter(Boolean).join(' · ') : ''}${p.noTarget ? ` · no target ${Math.round(p.noTarget / 60)}′` : ''}</div>
      <div class="row small">
        <a href="https://cdn.sourdoughrides.com/${esc(p.id)}/full_graph.svg" target="_blank" rel="noopener">Sourdough graph</a>
        <a href="https://members.onepeloton.com/classes/cycling?modal=classDetailsModal&classId=${esc(p.id)}" target="_blank" rel="noopener">Open on Peloton</a>
      </div>
      ${mm.length ? `<div class="warnline">⚠ ${esc(mm.join('; '))}</div>` : ''}
      <div class="actions3">
        <button type="button" class="btn ${locked ? 'primary' : ''}" id="lockBtn">${locked ? '🔒 Locked' : 'Lock'}</button>
        <button type="button" class="btn" id="moveBtn">Move…</button>
        <button type="button" class="btn" id="removeBtn">Remove</button>
      </div>
      <div class="parts">${parts.map(([k, v]) => `<span class="muted">${k}</span><span class="meter"><i style="width:${Math.round(v * 100)}%"></i></span><span class="num small">${Math.round(v * 100)}</span>`).join('')}</div>
      ${reasonList(p.reasons)}` : `<p class="muted">This slot is empty. Pick a ride from the alternatives below, or move another ride here.</p>
      <button type="button" class="btn" id="moveBtn">Move a ride here…</button>`}
    <h3 style="margin-top:4px">Alternatives<button type="button" class="hq" data-help="h-detail" aria-label="Help with alternatives" title="Help with alternatives">?</button></h3>
    <div class="small muted">Points show the change to the whole program's score if swapped in.</div>
    ${alts.map(a => `
      <div class="alt">
        <div class="row"><span style="font-weight:600">${esc(a.instructor)}</span><span class="delta num ${a.delta >= 0 ? 'pos' : 'neg'}">${a.delta >= 0 ? '+' : ''}${a.delta}</span></div>
        <div class="small">${esc(a.title)} <span class="type t-${a.type}">${TYPE_LABEL[a.type]}</span> ${usesBadge(a)}</div>
        ${reasonList(a.reasons)}
        <div class="row"><button type="button" class="btn" data-swap="${esc(a.id)}">Swap in</button>
          <a class="small" href="https://cdn.sourdoughrides.com/${esc(a.id)}/full_graph.svg" target="_blank" rel="noopener">Graph</a></div>
      </div>`).join('') || '<p class="muted small">No other eligible classes for this slot.</p>'}`;
  el.classList.add('open');
  el.scrollTop = 0;
  const lb = $('lockBtn');
  if (lb) lb.onclick = () => { if (!canEdit()) return; snapshot(); if (locked) delete locks[slot.key]; else locks[slot.key] = p.id; rebuild(); };
  const mb = $('moveBtn'); if (mb) mb.onclick = () => canEdit() && startMove(sel);
  const rb = $('removeBtn'); if (rb) rb.onclick = () => canEdit() && removeAt(sel);
  $('closeDetail').onclick = () => { sel = null; renderGrid(); renderDetail(); };
}
$('detail').addEventListener('click', e => {
  const id = e.target.dataset.swap; if (!id || !canEdit()) return;
  const d = drafts[cur], ids = idsOf(d), old = ids[sel];
  snapshot();
  ids[sel] = id; lockSlot(d, sel, id);      // a ride you picked stays put
  if (old) excluded.add(old);               // the one it replaced won't come back
  rebuild(ids);
  actToast('Swapped in');
});
function rebuild(ids) {
  const d = drafts[cur];
  ids = ids || d.picks.map(p => p && p.id);
  const nd = assemble(index, effective(), ids, Object.keys(locks), { wishes: compiled() });
  nd.sharedWithA = d.sharedWithA; nd.asRun = d.asRun;
  drafts[cur] = nd;
  renderAll();
}

// ---------------- wish list (prefs.js reads lines, engine.js drafts with them; Help › Wish list) ----------------
// One list per program being designed, shared by the designers (rpz-worker /planner/api/prefs). Typed lines are
// read into cards to confirm; saved wishes show what the current draft did with each (✓ / ~ / ✗) and one-tap fixes.
let wishCtx = null, wishes = [], pending = [], wishStale = false, wishBusy = false;
const PRIO_ORDER = ['must', 'strong', 'nice', 'avoid'];
const shortDate = t => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });

function planOptions() {
  const nums = (data?.programs || []).map(p => +(/^rpz-(\d+)$/.exec(p.slug) || [])[1]).filter(Boolean);
  const next = (nums.length ? Math.max(...nums) : 29) + 1;
  return [next, next + 1].map(n => ({ slug: `rpz-${n}`, name: `Program ${n}` }));
}
function wishPlan() {
  const opts = planOptions(), saved = store.get('rpzd-plan');
  return opts.some(o => o.slug === saved) ? saved : opts[0].slug;
}
function compiled() {
  if (!wishes.length || !wishCtx) return null;
  return compileWishes(wishes, wishCtx);
}
const wishError = planError;   // 401 → sign in; not the editor (409) → read-only with who is; else a toast
async function loadWishes() {
  $('wishPlan').innerHTML = planOptions().map(o => `<option value="${o.slug}"${o.slug === wishPlan() ? ' selected' : ''}>${o.name}</option>`).join('');
  try { wishes = await auth.wishList(session, wishPlan()); }
  catch (e) { wishes = []; $('wishLoadMsg').hidden = false; $('wishLoadMsg').textContent = 'Couldn’t load the wish list: ' + e.message; return; }
  $('wishLoadMsg').hidden = true;
  renderWishes();
}
// Another program: give up editing this one, then its designs, lock and wish list.
$('wishPlan').onchange = async e => {
  const to = e.target.value;
  if (editing) await stopEditing();   // releases the program picked before (wishPlan() still reads it)
  store.set('rpzd-plan', to);
  openD = null; designs = []; editLock = null; renderSaved(); renderEditBar();
  await Promise.all([loadWishes(), refreshPlan()]); wishStale = true; renderWishes();
};

async function wishCall(fn, msg) {
  if (wishBusy || !canEdit()) return;
  wishBusy = true;
  try { wishes = await fn(); wishStale = true; renderWishes(); if (msg) toast(msg); return true; }
  catch (e) { wishError(e); return false; }
  finally { wishBusy = false; }
}

// What a target stands for, in words, with the matched classes (title, instructor, date, length, TSS).
function targetHtml(target, count) {
  const m = matchTarget(target, { ...wishCtx, weeks: S.weeks });
  const row = c => `<li><b>${esc(c.title)}</b><span class="small muted"> · ${esc(c.instructor)} · ${esc(fmtDate(c.aired))} · ${c.min} min · TSS ${c.tss ?? '—'}</span></li>`;
  if (target.ids) return `<ul class="wclasses">${m.map(row).join('') || '<li class="small muted">Not in the class data.</li>'}</ul>`;
  const what = `Any ${esc(describeFilter(target.filter))}${(count || 1) > 1 ? ` · ${count} of them` : ''}`;
  return `<div class="small">${what} <span class="muted">(${m.length} class${m.length === 1 ? '' : 'es'} match)</span></div>` +
    (m.length ? `<ul class="wclasses">${m.slice(0, 3).map(row).join('')}${m.length > 3 ? `<li class="small muted">…and ${m.length - 3} more</li>` : ''}</ul>` : '');
}
const prioChips = (cur, attr) => `<div class="chips" role="group" aria-label="How much it matters">${PRIO_ORDER.map(p =>
  `<button type="button" class="chip p-${p}" ${attr}="${p}" aria-pressed="${cur === p}">${PRIORITY[p]}</button>`).join('')}</div>`;
const weekChips = (weeks, attr) => `<div class="chips weeks" role="group" aria-label="Which weeks"><button type="button" class="chip" ${attr}="0" aria-pressed="${!weeks || !weeks.length}">Any week</button>${
  Array.from({ length: S.weeks }, (_, i) => `<button type="button" class="chip" ${attr}="${i + 1}" aria-pressed="${!!weeks && weeks.includes(i + 1)}">${i + 1}</button>`).join('')}</div>`;
const toggleWeek = (weeks, w) => (w === 0 ? [] : (weeks || []).includes(w) ? weeks.filter(x => x !== w) : [...(weeks || []), w].sort((a, b) => a - b));
const cleanPlace = p => { const o = {}; for (const [k, v] of Object.entries(p || {})) if (Array.isArray(v) ? v.length : v) o[k] = v; return Object.keys(o).length ? o : null; };

// ---------- saved wishes, with the current draft's report ----------
function renderWishes() {
  if (!$('wishList')) return;
  const d = drafts[cur];
  const rep = d && wishes.length && index ? wishReport(index, d, effective(), compiled(), { locks, exclude: excluded, snapshot: data.snapshot }) : [];
  const by = Object.fromEntries(rep.map(r => [r.key, r]));
  const done = rep.filter(r => r.status === 'ok').length;
  $('wishSum').textContent = wishes.length ? (rep.length && !wishStale ? `${done} of ${wishes.length} honoured` : `${wishes.length} wish${wishes.length > 1 ? 'es' : ''}`) : 'none yet';
  $('wishStale').hidden = !wishStale || !wishes.length && !drafts.length;
  $('wishList').innerHTML = wishes.map(w => {
    const r = !wishStale && by[w.id], mark = r ? { ok: '✓', part: '~', no: '✗' }[r.status] : '';
    const place = describePlacement(w.placement);
    const who = `Added by ${esc(w.addedName || 'someone')}, ${shortDate(w.addedAt)}${w.updatedAt ? ` · changed by ${esc(w.updatedName || 'someone')}, ${shortDate(w.updatedAt)}` : ''}`;
    const fixes = r ? r.fixes.map(f => f.kind === 'week' ? `<button type="button" class="btn small" data-fix="week" data-week="${f.week}" data-id="${w.id}">Move to week ${f.week}</button>`
      : f.kind === 'anyway' ? `<button type="button" class="btn small" data-fix="anyway" data-id="${w.id}">Put it in ${esc(place.split(' · ')[0] || 'its week')} anyway</button>`
      : w.priority === 'must' ? `<button type="button" class="btn small" data-fix="strong" data-id="${w.id}">Make it Really want</button>` : '').join('') : '';
    return `<li class="wish ${r ? 's-' + r.status : ''}" data-id="${w.id}">
      <div class="wtop"><span class="prio p-${w.priority}">${PRIORITY[w.priority]}</span>${mark ? `<span class="wmark" aria-label="${{ '✓': 'honoured', '~': 'partly honoured', '✗': 'not honoured' }[mark]}">${mark}</span>` : ''}<span class="wraw">${esc(w.raw)}</span></div>
      ${targetHtml(w.target, w.target.count)}
      ${place ? `<div class="small">Where: ${esc(place)}</div>` : ''}
      ${r ? `<ul class="wlines">${r.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
      ${fixes ? `<div class="row wfix">${fixes}</div>` : ''}
      <div class="row small muted wmeta"><span>${who}</span><button type="button" class="btn small" data-edit="${w.id}">Change</button></div>
      <div class="wedit" id="wedit-${w.id}" hidden>
        ${prioChips(w.priority, 'data-eprio')}
        ${weekChips(w.placement?.weeks, 'data-eweek')}
        ${(w.target.count || 1) > 1 ? `<label class="small"><input type="checkbox" data-eapart${w.placement?.apart ? ' checked' : ''}> Not in the same week</label>` : ''}
        <div class="row"><button type="button" class="btn small" data-remove="${w.id}">Remove this wish</button><span class="small muted">To change the ride, remove it and type it again.</span></div>
      </div>
    </li>`;
  }).join('');
}

$('wishList').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const li = b.closest('li.wish'), id = li && +li.dataset.id, w = wishes.find(x => x.id === id);
  if (!w || !canEdit()) return;
  const plan = wishPlan();
  if (b.dataset.edit) { const ed = $('wedit-' + id); ed.hidden = !ed.hidden; return; }
  if (b.dataset.fix === 'week') return wishCall(() => auth.wishChange(session, plan, id, { placement: cleanPlace({ ...w.placement, weeks: [+b.dataset.week], anyway: false }) }), `Moved to week ${b.dataset.week}`);
  if (b.dataset.fix === 'anyway') return wishCall(() => auth.wishChange(session, plan, id, { placement: cleanPlace({ ...w.placement, anyway: true }) }), 'It will go in anyway');
  if (b.dataset.fix === 'strong') return wishCall(() => auth.wishChange(session, plan, id, { priority: 'strong' }), 'Now Really want');
  if (b.dataset.eprio) return wishCall(() => auth.wishChange(session, plan, id, { priority: b.dataset.eprio }), 'Saved');
  if (b.dataset.eweek) return wishCall(() => auth.wishChange(session, plan, id, { placement: cleanPlace({ ...w.placement, weeks: toggleWeek(w.placement?.weeks, +b.dataset.eweek) }) }), 'Saved');
  if (b.dataset.remove) {
    if (!confirm(`Remove this wish for everyone?\n\n${w.raw}`)) return;
    return wishCall(() => auth.wishRemove(session, plan, id), 'Removed');
  }
});
$('wishList').addEventListener('change', e => {
  if (!e.target.matches('[data-eapart]')) return;
  const id = +e.target.closest('li.wish').dataset.id, w = wishes.find(x => x.id === id);
  wishCall(() => auth.wishChange(session, wishPlan(), id, { placement: cleanPlace({ ...w.placement, apart: e.target.checked }) }), 'Saved');
});
$('wishRedraft').onclick = () => canEdit() && generateNow(true);

// ---------- typed lines → cards to confirm ----------
$('wishRead').onclick = () => {
  if (!canEdit()) return;
  const lines = $('wishText').value.split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) { toast('Type a wish first'); return; }
  if (lines.length > 20) { toast('Up to 20 wishes at a time'); return; }
  const ctx = { ...wishCtx, weeks: S.weeks };
  pending = lines.map(l => readLine(l, ctx));
  renderPending();
};
const ready = c => c.priority && c.target && c.status !== 'unread';
function renderPending() {
  const el = $('wishConfirm');
  if (!pending.length) { el.innerHTML = ''; $('wishAddBox').hidden = false; return; }
  $('wishAddBox').hidden = true;
  const n = pending.filter(ready).length, all = n === pending.length;
  el.innerHTML = `<p class="small">Here’s how I read ${pending.length > 1 ? 'each line' : 'it'}. Fix anything with a tap, then save.</p>` + pending.map((c, i) => `
    <div class="wcard${ready(c) ? '' : ' ask'}" data-i="${i}">
      <div class="wraw">“${esc(c.raw)}”</div>
      ${c.question && !c.target ? `<div class="warnline">${esc(c.question)}</div>` : ''}
      ${c.status === 'unread' ? `<div class="row"><input type="text" class="wfixtext" value="${esc(c.raw)}" aria-label="Change this wish"><button type="button" class="btn small" data-reread="${i}">Read again</button></div>` : ''}
      ${c.target ? targetHtml(c.target, c.target.count) : ''}
      ${!c.target && c.choices.length ? `<div class="wchoices">${c.choices.map((x, k) => `<button type="button" class="btn small" data-choice="${k}">${esc(x.label)}</button>`).join('')}</div>` : ''}
      ${c.target && c.choices.length ? `<button type="button" class="btn small linkish" data-rechoose="${i}">Choose a different ride</button>` : ''}
      ${c.note ? `<div class="small muted">${esc(c.note)}</div>` : ''}
      ${c.status !== 'unread' ? `${c.priority ? '' : '<div class="small"><b>How much does this matter?</b></div>'}${prioChips(c.priority, 'data-prio')}${weekChips(c.placement?.weeks, 'data-week')}` : ''}
      ${c.target && (c.target.count || 1) > 1 ? `<label class="small"><input type="checkbox" data-apart${c.placement?.apart ? ' checked' : ''}> Not in the same week</label>` : ''}
      <button type="button" class="btn small" data-drop="${i}">Leave this one out</button>
    </div>`).join('') + `
    <div class="row wsave"><button type="button" class="btn primary" id="wishSave"${all ? '' : ' disabled'}>Save ${pending.length} wish${pending.length > 1 ? 'es' : ''}</button>
      <button type="button" class="btn" id="wishCancel">Cancel</button>
      ${all ? '' : `<span class="small muted">Answer the ${pending.length - n === 1 ? 'question' : `${pending.length - n} questions`} above first.</span>`}</div>`;
  $('wishSave').onclick = saveWishes;
  $('wishCancel').onclick = () => { pending = []; renderPending(); };
}
$('wishConfirm').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const card = b.closest('.wcard'), c = card && pending[+card.dataset.i];
  if (b.dataset.drop) { pending.splice(+b.dataset.drop, 1); if (!pending.length) $('wishText').value = ''; return renderPending(); }
  if (!c) return;
  if (b.dataset.prio) c.priority = b.dataset.prio;
  else if (b.dataset.week) c.placement = cleanPlace({ ...c.placement, weeks: toggleWeek(c.placement?.weeks, +b.dataset.week) });
  else if (b.dataset.choice) { c.target = c.choices[+b.dataset.choice].target; c.status = 'ok'; }
  else if (b.dataset.rechoose) { c.target = null; }
  else if (b.dataset.reread) {
    const t = card.querySelector('.wfixtext').value.trim();
    if (t) pending[+card.dataset.i] = readLine(t, { ...wishCtx, weeks: S.weeks });
  }
  renderPending();
});
$('wishConfirm').addEventListener('change', e => {
  if (!e.target.matches('[data-apart]')) return;
  const c = pending[+e.target.closest('.wcard').dataset.i];
  c.placement = cleanPlace({ ...c.placement, apart: e.target.checked });
});
async function saveWishes() {
  const items = pending.map(c => ({ raw: c.raw, priority: c.priority, target: c.target, placement: c.placement }));
  const ok = await wishCall(() => auth.wishAdd(session, wishPlan(), items), `Saved ${items.length} wish${items.length > 1 ? 'es' : ''}`);
  if (ok) { pending = []; $('wishText').value = ''; renderPending(); $('wishPanel').open = true; }
}

// ---------------- export ----------------
async function copyOut(title, text) {
  try { await navigator.clipboard.writeText(text); toast(title + ' copied'); }
  catch (e) { $('copyTitle').textContent = title; $('copyText').value = text; $('copyDlg').showModal(); $('copyText').select(); }
}
$('copyClose').onclick = () => $('copyDlg').close();
$('copyIds').onclick = () => copyOut('Class IDs', drafts[cur].picks.map(p => p ? p.id : '').join('\n'));
$('copyReddit').onclick = () => {
  const d = drafts[cur];
  const adds = d.weekTss.map(w => { const z = weekZoneMinutes(d, w.week); return extraEasy(z, z.reduce((a, b) => a + b, 0)); });
  const avg = Math.round(adds.reduce((a, b) => a + b, 0) / adds.length), pct = Math.round(easyTarget() * 100);
  let md = `# RedditPZ Program — ${S.weeks} weeks\n\nRides on Mon / Wed / Thu / Sat.\n\nWant ${pct}% of your riding in Z1–Z2? Add about **${avg} minutes a week** of easy Z1–Z2 riding outside the program (each week below shows its own amount).\n`;
  for (const w of [...new Set(d.slots.map(x => x.week))]) {
    md += `\n**Week ${w}** (${S.enduranceWeeks.includes(w) ? 'endurance' : 'build'} week${adds[w - 1] ? `; add ~${adds[w - 1]} min easy for ${pct}% Z1–Z2` : ''})\n\n| Day | Class | Instructor | TSS |\n|:-|:-|:-|-:|\n`;
    d.slots.forEach((slot, i) => {
      if (slot.week !== w) return;
      const p = d.picks[i];
      md += p ? `| ${slot.day} | [${p.title}](https://members.onepeloton.com/classes/cycling?modal=classDetailsModal&classId=${p.id}) | ${p.instructor} | ${p.tss} |\n` : `| ${slot.day} | — | | |\n`;
    });
  }
  copyOut('Reddit post', md);
};

// ---------------- shared designs and one editor at a time (Help › Sharing and editing) ----------------
// Designs are kept per program in the Worker (/planner/api/designs), so the designers open each other's work.
// Only one designer edits a program at a time: Start editing takes a 5-minute lease that this page renews every
// minute while you're active; Done editing, signing out, leaving the page or 5 minutes without a tap or key give
// it up. Everyone else gets the program read-only (look and copy) and sees who is editing. The Worker checks the
// lease on every change, and a save over a design must name the version it was opened at.
const IDLE_MS = 5 * 60_000, TICK_MS = 60_000;
let editing = false, editLock = null, designs = [], openD = null, lastActive = Date.now(), lockBusy = false;

const fmtWhen = t => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const lockKey = l => (l ? `${l.name}|${l.mine}|${l.live}` : 'none');
function canEdit() {
  if (editing) return true;
  toast(editLock?.live && !editLock.mine ? `${editLock.name} is editing. You can look and copy.` : 'Tap Start editing first');
  return false;
}
// Read-only: settings controls disabled (the rest is hidden by CSS on body.readonly).
function applyReadOnly() {
  document.body.classList.toggle('readonly', !editing);
  $('settings').querySelectorAll('input, select, button').forEach(x => {
    if (x.classList.contains('hq') || x.classList.contains('pop-x') || x.id === 'closeSettings') return;
    x.disabled = !editing;
  });
}
function renderEditBar() {
  const l = editLock, plan = planOptions().find(o => o.slug === wishPlan());
  $('editBar').classList.toggle('mine', editing);
  $('editMsg').textContent = editing ? `You’re editing ${plan?.name || ''}.`
    : l && l.live && !l.mine ? `${l.name || 'Another designer'} is editing. You can look and copy.`
    : l && !l.live && !l.mine ? `${l.name || 'Another designer'} was editing but has been away for a while.`
    : 'Read-only. No one else is editing.';
  $('editStart').hidden = editing || !!(l && l.live && !l.mine);
  $('editStart').textContent = l && !l.live && !l.mine ? 'Take over' : 'Start editing';
  $('editStop').hidden = !editing;
  $('openInfo').hidden = !openD;
  if (openD) {
    const now = designs.find(x => x.id === openD.id), newer = now && now.version > openD.version;
    $('openMsg').textContent = `Open: ${openD.name} · saved by ${openD.savedName || 'someone'}, ${fmtWhen(openD.savedAt)}` +
      (newer ? ` · ${now.savedName || 'Someone'} saved a newer version` : '');
    $('openNewer').hidden = !newer;
  }
  $('deleteDesign').hidden = !openD;
  $('saveDesign').textContent = openD ? 'Save' : 'Save as a design';
  const old = oldDesigns();
  $('moveOld').hidden = !editing || !old.length;
  if (old.length) $('moveOldMsg').textContent = `${old.length} design${old.length > 1 ? 's are' : ' is'} saved only in this browser.`;
  $('moveOldBtn').textContent = `Move ${old.length > 1 ? 'them' : 'it'} to ${plan?.name || 'this program'}`;
}
function setEditing(on, msg) {
  if (on === editing) { renderEditBar(); if (msg) toast(msg); return; }
  editing = on;
  if (!on) { moveFrom = null; pending = []; renderPending(); hideActToast(); }
  applyReadOnly();
  if (drafts.length) renderAll();
  renderEditBar();
  if (msg) toast(msg);
}
// A change the Worker refused because this page isn't (or is no longer) the editor, or a stale save.
function lockLost(e) {
  if (e.status !== 409 || !e.body?.notEditing) return false;
  editLock = e.body.lock ?? null;
  setEditing(false, e.message);
  return true;
}
function planError(e) {
  if (e.status === 401) { showSignin(e.body?.error === 'SIGNIN_EXPIRED' ? 'Your sign-in expired. Please sign in again.' : ''); return; }
  if (lockLost(e)) return;
  toast(e instanceof TypeError ? 'Couldn’t reach the server. Try again.' : e.message);
}
function took(res) { designs = res.designs || designs; editLock = res.lock ?? null; renderSaved(); renderEditBar(); }

// The program's designs and who is editing. Called on load, every minute while read-only, and after changes.
async function refreshPlan() {
  const before = lockKey(editLock);
  try { took(await auth.designList(session, wishPlan())); }
  catch (e) { if (e.status === 401) return planError(e); return; }   // try again next minute
  if (editing && !(editLock?.mine && editLock.live)) setEditing(false, editLock?.live ? `${editLock.name} took over editing.` : 'Editing stopped.');
  return before !== lockKey(editLock);
}

async function lockCall(op) {
  if (lockBusy) return null;
  lockBusy = true;
  try { const r = await auth.lockOp(session, wishPlan(), op); editLock = r.lock; return r; }
  catch (e) { planError(e); return null; }
  finally { lockBusy = false; renderEditBar(); }
}
$('editStart').onclick = async () => {
  if (!await lockCall('take')) return;
  lastActive = Date.now();
  setEditing(true, 'You’re editing. Others see it read-only.');
  await loadWishes();   // the newest list, now that no one else can change it
  if (!openD && designs.length) toast('Pick a saved design under “Open saved…”, or keep this draft');
};
async function stopEditing(msg) {
  setEditing(false, msg);
  await lockCall('release');
}
$('editStop').onclick = () => stopEditing('Done editing. The program is free for the others.');

// Every minute: the editor renews (or gives up after 5 idle minutes); everyone else checks who is editing.
document.addEventListener('pointerdown', () => { lastActive = Date.now(); }, true);
document.addEventListener('keydown', () => { lastActive = Date.now(); }, true);
async function tick() {
  if (!session || !data || document.hidden) return;
  if (editing) {
    if (Date.now() - lastActive > IDLE_MS) return stopEditing('You were away for 5 minutes, so editing stopped. Tap Start editing to go on.');
    const r = await lockCall('renew');
    if (!r && editing) { await refreshPlan(); }
    return;
  }
  if (await refreshPlan()) await loadWishes();   // someone started or stopped editing: their wish changes are in
}
setInterval(tick, TICK_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
window.addEventListener('pagehide', () => { if (editing && session) auth.lockReleaseOnExit(session, wishPlan()); });

// ----- saving and opening -----
function designBody() {
  return { settings: S, insOrder, locks, excluded: [...excluded], ids: drafts[cur].picks.map(p => p && p.id) };
}
const defaultName = () => `${S.weeks}-wk ${drafts[cur]?.asRun ? `as run ${drafts[cur].asRun}` : `draft ${'ABC'[cur] || ''}`} · ${new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
function renderSaved() {
  $('loadDesign').innerHTML = `<option value="">${designs.length ? 'Open saved…' : 'No saved designs yet'}</option>` + designs.map(x =>
    `<option value="${x.id}">${esc(x.name)} · ${esc(first(x.savedName))} ${esc(fmtWhen(x.savedAt))}</option>`).join('');
}
async function saveNew(name) {
  if (!canEdit() || !drafts.length) return;
  try {
    const r = await auth.designAdd(session, wishPlan(), [{ name, body: designBody() }]);
    took(r);
    const d = designs.find(x => x.id === r.saved[0].id);
    openD = d ? { ...d } : null;
    renderEditBar();
    toast('Saved for both designers');
  } catch (e) { planError(e); }
}
$('saveAsNew').onclick = () => {
  if (!canEdit() || !drafts.length) return;
  const name = prompt('Name this design', openD ? openD.name + ' (copy)' : defaultName());
  if (name && name.trim()) saveNew(name.trim().slice(0, 80));
};
$('saveDesign').onclick = async () => {
  if (!canEdit() || !drafts.length) return;
  if (!openD) return saveNew(defaultName());
  try {
    const r = await auth.designSave(session, wishPlan(), openD.id, openD.version, { body: designBody() });
    took(r);
    openD = { ...openD, ...designs.find(x => x.id === openD.id) };
    renderEditBar();
    toast('Saved');
  } catch (e) {
    if (e.status === 409 && e.body?.stale) {
      if (confirm(`${e.message}\n\nSave what you have as a new design instead?`)) saveNew(`${openD.name} (mine)`.slice(0, 80));
      return;
    }
    if (e.status === 400 && /not found/.test(e.message)) { openD = null; renderEditBar(); refreshPlan(); }
    planError(e);
  }
};
$('deleteDesign').onclick = async () => {
  if (!canEdit() || !openD) return;
  if (!confirm(`Delete “${openD.name}” for everyone?`)) return;
  try { took(await auth.designRemove(session, wishPlan(), openD.id)); openD = null; renderEditBar(); toast('Deleted'); }
  catch (e) { planError(e); }
};
function showDesign(x) {
  S = { ...defaultSettings(x.body.settings.weeks || 9), ...x.body.settings }; insOrder = x.body.insOrder; locks = x.body.locks || {};
  excluded = new Set(x.body.excluded || []); history = []; moveFrom = null;
  renderSettings();
  index = prepare(structuredClone(data), effective());
  drafts = [assemble(index, effective(), x.body.ids, Object.keys(locks), { wishes: compiled() })]; cur = 0; sel = null; wishStale = false;
  openD = { id: x.id, version: x.version, name: x.name, savedName: x.savedName, savedAt: x.savedAt };
  renderAll(); renderEditBar();
}
async function openSaved(id, quiet) {
  try {
    const r = await auth.designOpen(session, wishPlan(), id);
    took(r);
    showDesign(r.design);
    if (!quiet) toast('Opened ' + r.design.name);
    return true;
  } catch (e) { planError(e); refreshPlan(); return false; }
}
$('openNewer').onclick = () => openD && openSaved(openD.id);
$('loadDesign').onchange = e => { const id = +e.target.value; e.target.value = ''; if (id && data) openSaved(id); };

// Designs saved in this browser before they were shared: offered once to the editor, moved in one call.
function oldDesigns() { try { return JSON.parse(store.get('rpzd-designs') || '[]').slice(0, 20); } catch (e) { return []; } }
$('moveOldBtn').onclick = async () => {
  const old = oldDesigns();
  if (!canEdit() || !old.length) return;
  try {
    const r = await auth.designAdd(session, wishPlan(), old.map(x => ({ name: String(x.name || 'Saved design').slice(0, 80),
      body: { settings: x.settings, insOrder: x.insOrder || [], locks: x.locks || {}, excluded: x.excluded || [], ids: x.ids } })));
    store.set('rpzd-designs-moved', store.get('rpzd-designs'));   // kept as a backup, no longer offered
    store.set('rpzd-designs', '[]');
    took(r);
    toast(`Moved ${old.length} design${old.length > 1 ? 's' : ''}`);
  } catch (e) { planError(e); }
};

// ---------------- help ----------------
// help.html holds the text (loaded the first time Help opens). A ? with data-help="h-…" opens Help at that topic
// (Settings parts are h-set-…); the ? in the header (data-help="") opens it with every topic collapsed.
// One topic open at a time. Help is a dialog over the planner, so a draft in progress stays as it is.
let helpLoaded = null;
function loadHelp() {
  return helpLoaded || (helpLoaded = fetch('help.html').then(r => { if (!r.ok) throw new Error(r.status); return r.text(); }).then(t => {
    const c = new DOMParser().parseFromString(t, 'text/html').getElementById('helpContent');
    $('helpBody').innerHTML = (c ? c.innerHTML : '<p class="muted">Help is unavailable right now.</p>') + `<p class="small muted pagever">Page version ${PAGE_VERSION}</p>`;
    $('helpBody').querySelectorAll('details').forEach(x => x.addEventListener('toggle', () => {
      if (x.open) [...x.parentElement.children].forEach(o => { if (o !== x && o.tagName === 'DETAILS') o.open = false; });
    }));
  }).catch(() => { helpLoaded = null; $('helpBody').innerHTML = '<p class="muted">Couldn’t load help. Check your connection and try again.</p>'; }));
}
async function openHelp(id) {
  if (!$('helpView').open) $('helpView').showModal();
  await loadHelp();
  $('helpBody').querySelectorAll('details').forEach(d => { d.open = false; });
  const t = id && document.getElementById(id);
  if (t && $('helpBody').contains(t)) {
    for (let d = t; d; d = d.parentElement.closest('details')) d.open = true;
    t.scrollIntoView({ block: 'start' });
  } else $('helpView').scrollTop = 0;
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-help]');
  if (b) { e.preventDefault(); e.stopPropagation(); openHelp(b.dataset.help); return; }
  const a = e.target.closest('#helpBody a[href^="#h-"]');   // links between topics
  if (a) { e.preventDefault(); openHelp(a.getAttribute('href').slice(1)); }
}, true);
$('helpClose').onclick = () => $('helpView').close();
$('helpView').addEventListener('click', e => { if (e.target === $('helpView')) $('helpView').close(); });   // tap outside the sheet

// ---------------- phone sheets ----------------
// Popups: Settings (the gear, every width where settings aren't a side column), and on a phone held sideways the
// wish list and the two charts (chips in the header). One open at a time; ✕, Done, a tap outside or Esc closes it.
// Sideways = RPZ Challenges' phone rule; keep it in step with styles.css.
const SIDEWAYS = matchMedia('(orientation: landscape) and (max-height: 500px) and (min-width: 600px)');
const POPS = ['settings', 'wishPanel', 'tssPane', 'zonePane'];
function closePops() {
  for (const id of POPS) $(id).classList.remove('open');
  $('closeSettings').hidden = true; $('popBack').hidden = true;
  document.querySelectorAll('[data-pop]').forEach(b => b.setAttribute('aria-pressed', 'false'));
}
function openPop(id) {
  closePops();
  const el = $(id);
  el.classList.add('open');
  if (id === 'settings') $('closeSettings').hidden = false;
  if (id === 'wishPanel') el.open = true;
  $('popBack').hidden = false;
  document.querySelector(`[data-pop="${id}"]`)?.setAttribute('aria-pressed', 'true');
  if ((id === 'tssPane' || id === 'zonePane') && drafts.length) renderSummary();   // charts fit the popup's width
}
$('openSettings').onclick = () => $('settings').classList.contains('open') ? closePops() : openPop('settings');
$('closeSettings').onclick = closePops;
$('popBack').onclick = closePops;
document.querySelectorAll('[data-pop]').forEach(b => b.onclick = () => $(b.dataset.pop).classList.contains('open') ? closePops() : openPop(b.dataset.pop));
document.querySelectorAll('[data-popclose]').forEach(b => b.onclick = e => { e.preventDefault(); closePops(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('popBack').hidden && !$('helpView').open) closePops(); });
// Sideways, the wish list popup stays open (its heading doesn't fold it).
$('wishPanel').querySelector('summary').addEventListener('click', e => { if (SIDEWAYS.matches) e.preventDefault(); });
// Sideways, the instructor shares and warnings go in the TSS popup; otherwise under the charts as before.
function placeSummaryRest() { (SIDEWAYS.matches ? $('tssPane') : $('summaryPanel')).appendChild($('summaryRest')); }
SIDEWAYS.addEventListener('change', () => { closePops(); placeSummaryRest(); if (drafts.length) renderSummary(); });
placeSummaryRest();

// ---------------- start ----------------
renderSaved();
try { localStorage.removeItem('rpzd-data'); } catch (e) {}   // the old file-picker cache; the catalog now lives in Cache Storage
renderSettings();
{
  const discord = auth.finishDiscord(), token = auth.loadToken();
  if (discord) signedIn(discord);
  else if (token) start(token);
  else showSignin();
}
