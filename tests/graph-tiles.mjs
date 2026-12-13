// Browser check of the grid's Details | Graphs switch, on a MADE-UP catalog (no RPZ class data needed):
// 9-week and 6-week programs, Fill (default) and To scale, a ride with no zone profile ("No profile"), the shared time scale (shorter rides draw
// narrower), the choice remembered across a reload, selecting a tile, and no extra requests when switching.
// Usage: node tests/graph-tiles.mjs   Screenshots go to tests/screenshots/ (git-ignored).
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(root, 'tests/screenshots');
mkdirSync(shots, { recursive: true });

// ---- a made-up catalog in the Worker's shape (version 2) ----
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const pick = a => a[Math.floor(rnd() * a.length)];
const INS = ['Matt Wilpers', 'Denis Morton', 'Christian Vande Velde', "Christine D'Ercole", 'Ben Alldis', 'Olivia Amato',
  'Sam Yo', 'Erik Jäger', 'Charlotte Weidenbach', 'Hannah Frankson', 'Tunde Oyeneyin', 'Jess King'];
const ZONES = { PZE: [2, 2, 3, 3, 4], PZ: [2, 3, 4, 4, 5, 5], PZMax: [2, 4, 6, 7], PZR: [1, 1, 2], ProC: [3, 4, 5, 6] };
const classes = [];
for (let n = 1; n <= 1600; n++) {
  const type = pick(['PZE', 'PZE', 'PZE', 'PZ', 'PZ', 'PZMax', 'PZR', 'ProC']);
  const min = type === 'PZMax' ? pick([30, 45]) : pick([30, 45, 45, 45, 60, 60, 75, 90]);
  const seg = [], zoneSec = [0, 0, 0, 0, 0, 0, 0];
  let t = 60 + 180;                                   // 3 untargeted minutes: the engine fills in a spin-up
  while (t < 60 + min * 60 - 120) {                   // the last 2 minutes: cool-down
    const len = Math.min(60 + min * 60 - 120 - t, 60 * (1 + Math.floor(rnd() * 4)));
    const z = pick(ZONES[type]);
    seg.push(t, t + len - 1, z); zoneSec[z - 1] += len; t += len;
  }
  zoneSec[1] += 300;                                  // warm-up and cool-down counted as Z2, as Peloton's totals do
  const noSeg = n % 8 === 0;                          // 1 in 8: zone totals but no profile (still pickable)
  const id = n.toString(16).padStart(8, '0') + 'fa4e' + 'd'.repeat(20);
  classes.push({ id, title: `${min} min ${type} Ride`, instructor: pick(INS), min, type,
    aired: new Date(Date.UTC(2020, 0, 1) + Math.floor(rnd() * 2400) * 864e5).toISOString().slice(0, 10),
    tss: Math.round(min * (type === 'PZE' ? 0.65 : type === 'PZR' ? 0.4 : 0.95) * (0.9 + rnd() * 0.2)),
    zoneSec, seg: noSeg ? null : seg, purged: false, lang: 'english' });
}
const programs = [1, 2, 3].map(p => ({ slug: `rpz-${p}`, name: `Program ${p}`, start: `2026-0${p * 2}-01`, days: ['Mon', 'Wed', 'Thu', 'Sat'],
  weeks: 9, rides: Array.from({ length: 36 }, (_, k) => ({ week: 1 + (k >> 2), day: ['Mon', 'Wed', 'Thu', 'Sat'][k % 4], id: pick(classes).id })) }));
// A 6-week Program as run, with one class the catalog doesn't have (its slot stays empty) and one reused from rpz-1.
const run6 = Array.from({ length: 24 }, (_, k) => ({ week: 1 + (k >> 2), day: ['Mon', 'Wed', 'Thu', 'Sat'][k % 4],
  id: k === 5 ? 'f'.repeat(32) : k === 2 ? programs[0].rides[0].id : classes.filter(c => c.seg && c.type === (k % 4 === 1 ? 'PZE' : 'PZ'))[k].id }));
programs.push({ slug: 'rpz-4', name: 'Program 4', start: '2026-11-16', days: ['Mon', 'Wed', 'Thu', 'Sat'], weeks: 6, rides: run6 });
const catalogText = JSON.stringify({ version: 2, snapshot: '2026-12-12 23:00:00', classes, programs });

// ---- static server + fake Worker ----
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((req, res) => {
  const path = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname.replace(/\/$/, '/index.html')));
  try { const body = readFileSync(path); res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' }); res.end(body); }
  catch (e) { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `rpz1.${b64({ r: 'discord:1', e: Math.floor(Date.now() / 1000) + 86400 })}.sig`;
const ETAG = '"fake@graph-tiles"';

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

async function open(ctx) {
  const log = [], errors = [];
  let lock = null;
  await ctx.route(/fonts\.(googleapis|gstatic)\.com|accounts\.google\.com/, r => r.abort());
  await ctx.route('https://rpz-worker.spinzalot88.workers.dev/**', async route => {
    const req = route.request(), url = new URL(req.url()), h = await req.allHeaders();
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    log.push(url.pathname);
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag', 'Access-Control-Allow-Headers': 'Authorization, If-None-Match, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status, b) => route.fulfill({ status, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const t = Date.now(), view = () => lock && { name: 'Jim', mine: true, live: true, since: t, until: t + 300000, now: t };
    if (url.pathname === '/planner/api/me') return json(200, { ok: true, allowed: true, riderId: 'discord:1', name: 'Jim', snapshot: '2026-12-12 23:00:00' });
    if (url.pathname === '/planner/api/catalog') {
      if (h['if-none-match'] === ETAG) return route.fulfill({ status: 304, headers: { ...cors, ETag: ETAG } });
      return route.fulfill({ status: 200, headers: { ...cors, 'Content-Type': 'application/json', ETag: ETAG }, body: catalogText });
    }
    if (url.pathname.startsWith('/planner/api/prefs')) return json(200, { ok: true, prefs: [], lock: view() });
    if (url.pathname === '/planner/api/lock') { lock = body.op === 'release' ? null : true; return json(200, { ok: true, lock: view() }); }
    if (url.pathname.startsWith('/planner/api/designs')) return json(200, { ok: true, designs: [], lock: view() });
    return json(404, { ok: false, error: 'Not found' });
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|net::|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(t => localStorage.setItem('rpzToken', t), TOKEN);
  await page.goto(BASE);
  await page.waitForSelector('#work:not([hidden])', { timeout: 30000 });
  await page.waitForSelector('#grid .cell');
  return { page, log, errors };
}

// Every graph tile's drawn width (px) and its ride length; the tile's own width for comparison.
const tiles = page => page.$$eval('#grid .cell:not(.empty-slot)', cs => cs.map(c => {
  const svg = c.querySelector('svg.tgraph'), r = svg && svg.getBoundingClientRect();
  let right = 0;
  if (svg) for (const b of svg.querySelectorAll('rect[style]')) right = Math.max(right, b.getBoundingClientRect().right - r.left);
  return { min: +c.querySelector('.glen')?.textContent.replace('m', ''), svg: !!svg, label: svg?.getAttribute('aria-label') || null,
    none: !!c.querySelector('.tgraph.none'), drawn: right, width: r ? r.width : 0, type: !!c.querySelector('.type'), tss: !!c.querySelector('.tss'),
    zbar: !!c.querySelector('.zbar'), faint: svg ? svg.querySelectorAll('rect[fill]').length : 0, light: svg ? svg.querySelectorAll('rect[opacity]').length : 0 };
}));

const browser = await chromium.launch();
try {
  for (const [name, device] of [['desktop', { viewport: { width: 1280, height: 860 } }], ['phone', devices['iPhone 13']]]) {
    const ctx = await browser.newContext(device);
    const { page, log, errors } = await open(ctx);
    check(await page.getAttribute('#viewDetails', 'aria-pressed') === 'true', `${name}: Details is the default`);
    check(await page.locator('#grid .cell .zbar').count() > 0 && await page.locator('#grid svg.tgraph').count() === 0, `${name}: Details tiles keep the zone bar, no graphs`);

    // 9 weeks, Graphs.
    const before = log.length;
    await page.click('#viewGraphs');
    await page.waitForSelector('#grid svg.tgraph');
    let ts = await tiles(page);
    check(log.length === before, `${name}: switching to Graphs makes no requests`);
    check(await page.locator('#grid tbody tr').count() === 9, `${name}: 9-week program`);
    check(ts.every(t => !t.type && !t.tss && !t.zbar), `${name}: Graphs tiles drop the type pill, TSS and zone bar`);
    check(ts.every(t => t.min > 0), `${name}: Graphs tiles keep the ride length`);
    check(ts.filter(t => t.svg).every(t => t.label === `Zone profile, ${t.min} min` && t.faint === 4), `${name}: each graph has its aria-label and the faint Z1–Z7 bands`);
    check(ts.some(t => t.light > 0), `${name}: estimated spin-ups and cool-down drawn lighter`);
    const none = ts.filter(t => t.none);
    check(none.length > 0 && none.every(t => !t.svg), `${name}: a ride with no profile shows "No profile" (${none.length})`);
    // Fill (default): every graph spans its whole tile, whatever its length.
    check(await page.isVisible('#scaleToggle') && await page.getAttribute('#scaleFill', 'aria-pressed') === 'true', `${name}: Fill | To scale shown in Graphs, Fill by default`);
    check(ts.filter(t => t.svg).every(t => t.drawn / t.width > 0.97), `${name}: Fill: every graph spans its tile`);
    await page.screenshot({ path: join(shots, `graphs-fill-9wk-${name}.png`), fullPage: name === 'desktop' });
    // To scale: drawn width / tile width ≈ ride length / longest ride, so a 45 reads shorter than a 60 or 90.
    const before2 = log.length;
    await page.click('#scaleCommon');
    ts = await tiles(page);
    check(log.length === before2, `${name}: switching to To scale makes no requests`);
    const g = ts.filter(t => t.svg), longest = Math.max(...ts.map(t => t.min));
    check(g.every(t => Math.abs(t.drawn / t.width - t.min / longest) < 0.04), `${name}: every graph on the same minutes-per-pixel (longest ${longest} min)`);
    const w45 = g.find(t => t.min === 45), wl = g.find(t => t.min === longest);
    check(w45 && wl && longest > 45 && w45.drawn < wl.drawn * 0.8, `${name}: a 45-min graph is visibly shorter than the ${longest}-min one`);
    await page.screenshot({ path: join(shots, `graphs-9wk-${name}.png`), fullPage: name === 'desktop' });

    // Tap a tile: selected outline and details panel, still in Graphs.
    await page.locator('#grid .cell:not(.empty-slot)').nth(2).click();
    await page.waitForTimeout(200);
    check(await page.locator('#grid .cell[aria-pressed=true] svg.tgraph, #grid .cell[aria-pressed=true] .tgraph.none').count() === 1, `${name}: tapping a graph tile selects it`);
    check(await page.locator('#detail svg.profile, #detail p.muted').count() > 0 && await page.locator('#detail h2').count() === 1, `${name}: the details panel opens`);
    if (name === 'phone') await page.locator('#closeDetail').click();

    // Remembered across a reload; then a 6-week program.
    await page.reload();
    await page.waitForSelector('#grid svg.tgraph');
    check(await page.getAttribute('#viewGraphs', 'aria-pressed') === 'true' && await page.getAttribute('#scaleCommon', 'aria-pressed') === 'true', `${name}: Graphs and To scale remembered after a reload`);
    await page.locator('#editStart').click();
    await page.waitForSelector('#w6:not([disabled])', { state: 'attached' });
    if (name === 'phone') await page.click('#openSettings');
    await page.click('#w6');
    await page.click('#genBtn');
    await page.waitForFunction(() => document.querySelectorAll('#grid tbody tr').length === 6, null, { timeout: 30000 });
    if (name === 'phone' && await page.locator('#closeSettings').isVisible()) await page.click('#closeSettings');
    ts = await tiles(page);
    const l6 = Math.max(...ts.map(t => t.min));
    check(ts.filter(t => t.svg).every(t => Math.abs(t.drawn / t.width - t.min / l6) < 0.04), `${name}: 6-week program: same scale rule (longest ${l6} min)`);
    await page.screenshot({ path: join(shots, `graphs-6wk-${name}.png`), fullPage: name === 'desktop' });

    // Back to Fill on the 6-week program, then Details: no requests.
    const n2 = log.length;
    await page.click('#scaleFill');
    check((await tiles(page)).filter(t => t.svg).every(t => t.drawn / t.width > 0.97), `${name}: 6-week program: Fill spans every tile`);
    await page.click('#viewDetails');
    check(!(await page.isVisible('#scaleToggle')), `${name}: Fill | To scale hidden in Details`);
    check(log.length === n2 && await page.locator('#grid svg.tgraph').count() === 0 && await page.locator('#grid .cell .type').count() > 0, `${name}: back to Details, nothing fetched`);
    check(await page.evaluate(() => localStorage.getItem('rpzd-tileView') + ' ' + localStorage.getItem('rpzd-tileScale')) === 'details fill', `${name}: choices saved in localStorage`);
    // As run: Design as of a past 6-week Program adds its real classes as a tab after the drafts.
    if (name === 'desktop') {
      await page.selectOption('#asOf', 'rpz-4');
      await page.click('#genBtn');
      await page.waitForSelector('#draftTabs .tab:nth-child(4)');
      check(/As run\s*rpz-4/.test(await page.textContent('#draftTabs .tab:nth-child(4)')), 'as run: a 4th tab "As run rpz-4" after the drafts');
      await page.click('#draftTabs .tab:nth-child(4)');
      await page.click('#viewGraphs');
      const ids = await page.$$eval('#grid .cell', cs => cs.map(c => c.classList.contains('empty-slot') ? null : c.dataset.i));
      check(await page.locator('#grid tbody tr').count() === 6 && ids.filter(Boolean).length === 23 && ids[5] === null,
        'as run: 6 weeks, 23 classes in their slots, the unknown class left empty');
      await page.locator('#grid .cell:not(.empty-slot)').first().click();
      check(new RegExp(run6[0].id).test(await page.innerHTML('#detail')), 'as run: week 1 Mon is the Program\'s own class');
      // Reuse badge: a tap shows which Program last used the class, without selecting the tile.
      const badge = page.locator('#grid .cell[data-i="2"] .uses');
      check(await badge.count() === 1, 'reuse badge: the class reused from rpz-1 shows a badge');
      const before = await page.getAttribute('#grid .cell[data-i="2"]', 'aria-pressed');
      await badge.click();
      check(await page.isVisible('#usesPop') && /Used in 1 prior program, last rpz-1/.test(await page.textContent('#usesPop')), 'reuse badge: a tap shows "Used in 1 prior program, last rpz-1"');
      check(await page.getAttribute('#grid .cell[data-i="2"]', 'aria-pressed') === before, 'reuse badge: the tap does not select the tile');
      await page.screenshot({ path: join(shots, 'uses-popup-desktop.png') });
      await page.locator('#grid .cell[data-i="3"]').click();
      check(!(await page.isVisible('#usesPop')) && await page.getAttribute('#grid .cell[data-i="3"]', 'aria-pressed') === 'true', 'reuse badge: a tap elsewhere closes it (and selects that tile)');
      // Safari may report a tap inside a <button> as on the button: a click on the tile at the badge's position counts.
      const sel0 = await page.getAttribute('#grid .cell[data-i="2"]', 'aria-pressed');
      await page.evaluate(() => {
        const cell = document.querySelector('#grid .cell[data-i="2"]'), r = cell.querySelector('.uses').getBoundingClientRect();
        cell.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
      });
      check(await page.isVisible('#usesPop') && await page.getAttribute('#grid .cell[data-i="2"]', 'aria-pressed') === sel0, 'reuse badge: a click reported on the tile at the badge shows the popup');
      await page.mouse.click(5, 5);
      // A fingertip just outside the badge (6 px left of it) still counts.
      const bb = await page.locator('#grid .cell[data-i="2"] .uses').boundingBox();
      await page.mouse.click(bb.x - 6, bb.y + bb.height / 2);
      check(await page.isVisible('#usesPop'), 'reuse badge: a tap 6 px outside the badge shows the popup');
      await page.mouse.click(5, 5);
      // Help shows the page version.
      await page.locator('.help-btn').click();
      await page.waitForSelector('#helpBody .pagever');
      check(/Page version \d{4}-\d{2}-\d{2}/.test(await page.textContent('#helpBody .pagever')), 'Help shows the page version');
      await page.locator('#helpClose').click();
      await page.click('#viewDetails');
      await page.screenshot({ path: join(shots, 'as-run-6wk-desktop.png'), fullPage: true });
      await page.click('#viewGraphs');
      await page.screenshot({ path: join(shots, 'as-run-6wk-graphs-desktop.png'), fullPage: true });
    }
    check(!errors.length, `${name}: no page errors ` + errors.join(' | '));
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
