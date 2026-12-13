// Browser check of the page: signed out, not on the list, expired sign-in, loading the catalog, the browser cache
// (a repeat visit gets a 304 and no download), drafting, the details panel, desktop and phone screenshots, and a phone held sideways
// (gear and chip popups, grid and details side by side).
// The Worker is faked with Playwright routes; the catalog comes from a local file (never committed).
// Usage: node tests/ui-smoke.mjs [.local/catalog.json]   Screenshots go to tests/screenshots/ (git-ignored).
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
// require(), so a global Playwright (NODE_PATH) works as well as `npm i --no-save playwright`.
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const catalogText = readFileSync(process.argv[2] || join(root, '.local/catalog.json'), 'utf8');
const shots = join(root, 'tests/screenshots');
mkdirSync(shots, { recursive: true });

// Static server for the repo folder.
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
const ETAG = '"2026-11-17_23:00:03@test"';

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

// A fresh browser context per scenario. mode: 'ok' | 'denied' | 'expired'. Returns the page and a request log.
// The wish list's fake store (one per scenario): GET/POST/PUT/DELETE /planner/api/prefs, as the Worker answers.
function wishApi(store, method, url, body) {
  const list = () => ({ ok: true, prefs: store.filter(w => w.plan === (body?.plan || url.searchParams.get('plan'))).map(({ plan, ...w }) => w) });
  if (method === 'POST') for (const it of body.items) store.push({ id: store.length + 1, plan: body.plan, raw: it.raw, priority: it.priority, target: it.target,
    placement: it.placement ?? null, addedName: 'Jim', addedAt: new Date().toISOString(), updatedName: null, updatedAt: null });
  const id = +url.pathname.split('/').pop(), w = store.find(x => x.id === id);
  if (method === 'PUT' && w) { for (const k of ['priority', 'target', 'placement']) if (k in body) w[k] = body[k]; w.updatedName = 'Jim'; w.updatedAt = new Date().toISOString(); }
  if (method === 'DELETE' && w) store.splice(store.indexOf(w), 1);
  return list();
}

// Shared designs and the edit lock, as the Worker answers (one fake server per scenario; the page signs in as Jim).
// st.lock: null or { holder, live }; st.designs: [{ id, plan, name, version, savedName, savedAt, body }].
function newPlanState() { return { lock: null, designs: [], nextId: 1 }; }
function planApi(st, method, url, body) {
  const t = Date.now();
  const view = () => st.lock && { name: st.lock.holder, mine: st.lock.holder === 'Jim', live: st.lock.live, since: t - 60000, until: t + (st.lock.live ? 240000 : -60000), now: t };
  const plan = body?.plan || url.searchParams.get('plan');
  const meta = ({ body: b, plan: p, ...d }) => d;
  const list = extra => [200, { ok: true, designs: st.designs.filter(d => d.plan === plan).slice().reverse().map(meta), lock: view(), ...extra }];
  const editor = st.lock && st.lock.holder === 'Jim' && st.lock.live;
  const notEditing = () => [409, { ok: false, notEditing: true, lock: view(),
    error: st.lock?.live && st.lock.holder !== 'Jim' ? `${st.lock.holder} is editing this program. You can look, but not change it.` : 'Tap Start editing first.' }];
  if (url.pathname === '/planner/api/lock') {
    if (body.op === 'take') { if (st.lock?.live && st.lock.holder !== 'Jim') return notEditing(); st.lock = { holder: 'Jim', live: true }; }
    if (body.op === 'renew') { if (st.lock?.holder !== 'Jim') return notEditing(); st.lock.live = true; }
    if (body.op === 'release' && st.lock?.holder === 'Jim') st.lock = null;
    return [200, { ok: true, lock: view() }];
  }
  const id = +url.pathname.split('/')[4], d = st.designs.find(x => x.id === id && x.plan === plan);
  if (method === 'GET' && id) return d ? list({ design: { ...meta(d), body: d.body } }) : [400, { ok: false, error: 'That design was not found: someone may have removed it.' }];
  if (method === 'GET') return list();
  if (!editor) return notEditing();
  const now = new Date().toISOString();
  if (method === 'POST') {
    const saved = body.items.map(it => { const n = { id: st.nextId++, plan, name: it.name, version: 1, savedName: 'Jim', savedAt: now, body: it.body }; st.designs.push(n); return { id: n.id, version: 1 }; });
    return list({ saved });
  }
  if (method === 'PUT') {
    if (!d) return [400, { ok: false, error: 'That design was not found: someone may have removed it.' }];
    if (d.version !== body.baseVersion) return [409, { ok: false, stale: true, error: `${d.savedName} saved a newer version of this design. Open it again to see it.`, current: meta(d), lock: view() }];
    Object.assign(d, body.name ? { name: body.name } : {}, body.body ? { body: body.body } : {}, { version: d.version + 1, savedName: 'Jim', savedAt: now });
    return list({ saved: [{ id: d.id, version: d.version }] });
  }
  if (method === 'DELETE' && d) st.designs.splice(st.designs.indexOf(d), 1);
  return list();
}

async function open(browser, { mode = 'ok', token = TOKEN, device = { viewport: { width: 1280, height: 860 } }, context, wishes = [], plan = newPlanState(), before } = {}) {
  const ctx = context || await browser.newContext(device);
  const log = [], errors = [];
  await ctx.route(/fonts\.(googleapis|gstatic)\.com|accounts\.google\.com/, r => r.abort());
  await ctx.route('https://rpz-worker.spinzalot88.workers.dev/**', async route => {
    const req = route.request(), url = new URL(req.url());
    const h = await req.allHeaders();
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    log.push({ path: url.pathname, method: req.method(), body, inm: h['if-none-match'] || null, auth: h['authorization'] || null });
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag', 'Access-Control-Allow-Headers': 'Authorization, If-None-Match, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status, body, extra = {}) => route.fulfill({ status, headers: { ...cors, 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body) });
    if (mode === 'expired') return json(401, { ok: false, error: 'SIGNIN_EXPIRED' });
    if (mode === 'denied') return json(403, { ok: false, error: 'Not a planner admin.', riderId: 'google:12345', name: 'Pat Rider' });
    if (url.pathname === '/planner/api/me') return json(200, { ok: true, allowed: true, riderId: 'discord:1', name: 'Jim', snapshot: '2026-11-17 23:00:03' });
    if (url.pathname === '/planner/api/catalog') {
      if (h['if-none-match'] === ETAG) return route.fulfill({ status: 304, headers: { ...cors, ETag: ETAG } });
      return route.fulfill({ status: 200, headers: { ...cors, 'Content-Type': 'application/json', ETag: ETAG }, body: catalogText });
    }
    if (url.pathname.startsWith('/planner/api/prefs')) return json(200, wishApi(wishes, req.method(), url, body));
    if (/^\/planner\/api\/(lock|designs)/.test(url.pathname)) { const [st, b] = planApi(plan, req.method(), url, body); return json(st, b); }
    return json(404, { ok: false, error: 'Not found' });
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|net::|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  if (before) await before(page);
  if (token) await page.addInitScript(t => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('rpzToken', t); sessionStorage.setItem('seeded', '1'); } }, token);
  await page.goto(BASE);
  return { page, ctx, log, errors };
}
const visible = (page, id) => page.locator('#' + id).isVisible();

const browser = await chromium.launch();
try {
  // 1. Signed out.
  {
    const { page, ctx, log, errors } = await open(browser, { token: null });
    await page.waitForSelector('#gateSignin:not([hidden])');
    check(await visible(page, 'discordBtn'), 'signed out: sign-in screen with the Discord button');
    check(log.length === 0, 'signed out: no calls to the Worker');
    check(!(await visible(page, 'work')), 'signed out: no planner shown');
    check(!errors.length, 'signed out: no page errors ' + errors.join(' | '));
    check(await page.locator('.help-btn').isVisible(), 'signed out: Help (?) button shown');
    await page.locator('#gateSignin .hq').click();
    await page.waitForSelector('#helpBody #h-signin[open]');
    check(true, 'signed out: the ? by "Sign in to start" opens Help at Signing in');
    await page.locator('#helpClose').click();
    await page.screenshot({ path: join(shots, 'signed-out-desktop.png') });
    await ctx.close();
  }
  // 2. Not on the list.
  {
    const { page, ctx, errors } = await open(browser, { mode: 'denied' });
    await page.waitForSelector('#gateDenied:not([hidden])');
    check((await page.textContent('#deniedId')) === 'google:12345' && (await page.textContent('#deniedName')) === 'Pat Rider', 'not allowed: shows the rider id and name to send Jim');
    check(await visible(page, 'signOutBtn'), 'not allowed: sign out offered');
    check(!errors.length, 'not allowed: no page errors ' + errors.join(' | '));
    await page.screenshot({ path: join(shots, 'not-allowed-desktop.png') });
    await ctx.close();
  }
  // 3. Expired session: back to sign-in with a message, and the token is dropped.
  {
    const { page, ctx } = await open(browser, { mode: 'expired' });
    await page.waitForSelector('#gateSignin:not([hidden])');
    check(/expired/.test(await page.textContent('#gateMsg')), 'expired: sign-in screen says the sign-in expired');
    check((await page.evaluate(() => localStorage.getItem('rpzToken'))) === null, 'expired: token removed');
    await ctx.close();
  }
  // 4. Allowed: loads, drafts, caches; a second visit revalidates (304) and still works.
  for (const [name, device] of [['desktop', { viewport: { width: 1280, height: 860 } }], ['phone', devices['iPhone 13']]]) {
    const { page, ctx, log, errors } = await open(browser, { device });
    await page.waitForSelector('#work:not([hidden])', { timeout: 30000 });
    await page.waitForSelector('#grid .cell');
    const cat = log.filter(x => x.path === '/planner/api/catalog');
    check(log[0]?.path === '/planner/api/me' && log[0].auth === 'Bearer ' + TOKEN, `${name}: /me first, with the session as a Bearer token`);
    check(cat.length === 1 && cat[0].inm === null, `${name}: first visit downloads the catalog`);
    check(/1,522 classes|classes/.test(await page.textContent('#dataStatus')), `${name}: header shows the data status`);
    check((await page.locator('#draftTabs button, #draftTabs [role=tab]').count()) >= 3, `${name}: three drafts`);
    check(!errors.length, `${name}: no page errors ` + errors.join(' | '));
    await page.screenshot({ path: join(shots, `loaded-${name}.png`), fullPage: name === 'desktop' });

    // Details panel for a ride.
    await page.locator('#grid .cell').first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `detail-${name}.png`) });
    check(await page.locator('#detail svg.profile').count() > 0, `${name}: details panel draws the class graph`);

    // Repeat visit in the same browser: If-None-Match → 304 → cached copy.
    log.length = 0;
    await page.reload();
    await page.waitForSelector('#work:not([hidden])', { timeout: 30000 });
    await page.waitForSelector('#grid .cell');
    const again = log.filter(x => x.path === '/planner/api/catalog');
    check(again.length === 1 && again[0].inm === ETAG, `${name}: repeat visit sends If-None-Match and loads from the browser cache`);
    check(!errors.length, `${name}: no page errors after reload ` + errors.join(' | '));

    // Help: an in-app sheet. The header ? opens every topic collapsed; a contextual ? opens just its topic
    // (Settings parts inside their topic); one topic open at a time; closing leaves the draft as it was.
    const gridBefore = await page.innerHTML('#grid');
    const openIds = () => page.$$eval('#helpBody details[open]', ds => ds.map(d => d.id));
    check(await page.locator('.help-btn').isVisible(), `${name}: Help (?) button shown`);
    await page.locator('.help-btn').click();
    await page.waitForSelector('#helpBody #h-start');
    const topics = await page.$$eval('#helpBody > details', ds => ds.map(d => d.id));
    check(topics.length === 16 && (await openIds()).length === 0, `${name}: header ? opens Help with all ${topics.length} topics collapsed`);
    await page.screenshot({ path: join(shots, `help-${name}.png`) });
    await page.locator('#h-grid > summary').click();
    await page.locator('#h-edit > summary').click();
    await page.waitForTimeout(150);   // toggle events fire after the click
    check(JSON.stringify(await openIds()) === '["h-edit"]', `${name}: opening a topic closes the one before`);
    await page.locator('#helpClose').click();

    // Every contextual ? points at a topic that exists.
    const targets = await page.$$eval('[data-help]', bs => [...new Set(bs.map(b => b.dataset.help).filter(Boolean))]);
    await page.locator('.help-btn').click();
    const bad = await page.evaluate(ids => ids.filter(id => !document.querySelector('#helpBody #' + id)), targets);
    check(targets.length >= 8 && !bad.length, `${name}: all ${targets.length} contextual ? targets exist in help.html ${bad.join(' ')}`);
    await page.locator('#helpClose').click();

    await page.locator('#grid th .hq').click();
    await page.waitForTimeout(200);
    check(JSON.stringify(await openIds()) === '["h-grid"]', `${name}: the ? by Week opens Reading the grid only`);
    await page.screenshot({ path: join(shots, `help-grid-${name}.png`) });
    await page.locator('#helpClose').click();
    if (name === 'desktop') {
      await page.locator('#settings h3:has-text("Weekly TSS") .hq').click();
      await page.waitForTimeout(200);
      check(JSON.stringify(await openIds()) === '["h-settings","h-set-tss"]', `${name}: the ? by Weekly TSS opens Settings at its Weekly TSS part`);
      await page.screenshot({ path: join(shots, `help-settings-${name}.png`) });
      await page.locator('#helpClose').click();
    }
    check(!(await page.locator('#helpView').evaluate(d => d.open)) && (await page.innerHTML('#grid')) === gridBefore, `${name}: closing Help leaves the draft as it was`);
    check(!errors.length, `${name}: no page errors in Help ` + errors.join(' | '));

    // help.html opened on its own: #h-… opens that topic.
    await page.goto(BASE + 'help.html#h-save');
    check(JSON.stringify(await page.$$eval('details[open]', ds => ds.map(d => d.id))) === '["h-save"]', `${name}: help.html#h-save opens on its own with that topic`);
    await ctx.close();
  }

  // 5. Wish list on a phone: type lines, answer what the reader asks, save, draft, read the report, tap a fix.
  {
    const store = [];
    const { page, ctx, log, errors } = await open(browser, { device: devices['iPhone 13'], wishes: store });
    await page.waitForSelector('#grid .cell', { timeout: 30000 });
    check(log.some(x => x.path === '/planner/api/prefs' && x.method === 'GET'), 'wishes: the list for the next program is loaded');
    check(await page.locator('#wishPlan').inputValue() === 'rpz-30', 'wishes: the list is for Program 30 (after rpz-29)');
    check(!(await page.locator('#wishAddBox').isVisible()), 'wishes: read-only until Start editing (no Add wishes box)');
    await page.locator('#editStart').click();
    await page.waitForSelector('#wishAddBox', { state: 'visible' });
    await page.screenshot({ path: join(shots, 'editing-phone.png') });
    await page.fill('#wishText', [
      "Must include Matt's 90 min PZE from Aug 22 in week 2",
      "I'd really like a Christine 75 PZ Max in week 5 or 6",
      'Charlotte 60 PZE Sep 18',
      'Avoid anything over 75 minutes in week 1',
    ].join('\n'));
    await page.locator('#wishRead').click();
    const cards = page.locator('#wishConfirm .wcard');
    check(await cards.count() === 4, 'wishes: one card per line');
    check(await page.locator('#wishSave').isDisabled(), 'wishes: Save waits until every question is answered');
    check(/No class matches Christine D'Ercole 75-min PZ Max/.test(await cards.nth(1).textContent()), 'wishes: no 75-min PZ Max: the card asks instead of guessing');
    check(/Matt Wilpers/.test(await cards.nth(0).textContent()) && /TSS 85/.test(await cards.nth(0).textContent()), 'wishes: a matched class shows instructor and TSS');
    check(/How much does this matter/.test(await cards.nth(2).textContent()), 'wishes: no priority word: the card asks how much it matters');
    await page.screenshot({ path: join(shots, 'wishes-confirm-phone.png'), fullPage: true });
    await cards.nth(1).locator('[data-choice]').first().click();                      // Christine PZ Max, any length
    await cards.nth(2).locator('[data-prio="nice"]').click();
    check(!(await page.locator('#wishSave').isDisabled()), 'wishes: answered with taps, Save is ready');
    await page.locator('#wishSave').click();
    await page.waitForSelector('#wishList li.wish');
    const post = log.find(x => x.method === 'POST' && x.path === '/planner/api/prefs');
    check(post && post.body.plan === 'rpz-30' && post.body.items.length === 4, 'wishes: saved in one call for rpz-30');
    check(post && post.body.items[1].target.filter?.type === 'PZMax' && post.body.items[1].target.filter.min === undefined
      && JSON.stringify(post.body.items[1].placement) === '{"weeks":[5,6]}', 'wishes: the chosen ride and weeks 5-6 are what is saved');
    check(post && post.body.items[2].priority === 'nice', 'wishes: the tapped priority is saved');
    check(await page.locator('#wishStale').isVisible(), 'wishes: "Draft again" offered after a change');
    await page.locator('#wishRedraft').click();
    await page.waitForFunction(() => document.querySelectorAll('#wishList .wmark').length === 4, null, { timeout: 30000 });
    const mustRow = page.locator('#wishList li.wish').first();
    check(/no 90-min ride in week 2/.test(await mustRow.textContent()), 'wishes: the must-have that can’t fit week 2 says why');
    check(await mustRow.locator('[data-fix=week][data-week="8"]').count() === 1, 'wishes: … and offers "Move to week 8"');
    check(/Kept out/.test(await page.locator('#wishList li.wish').nth(3).textContent()), 'wishes: the avoid is reported kept');
    check(/honoured/.test(await page.textContent('#wishSum')), 'wishes: the summary counts what was honoured');
    check(await page.locator('#grid .wishmark').count() >= 1, 'wishes: wished rides carry a ★ in the grid');
    await page.screenshot({ path: join(shots, 'wishes-report-phone.png'), fullPage: true });
    await mustRow.locator('[data-fix=week]').click();
    await page.waitForFunction(() => document.querySelector('#wishStale') && !document.querySelector('#wishStale').hidden);
    const put = log.find(x => x.method === 'PUT' && x.path.startsWith('/planner/api/prefs'));
    check(put && JSON.stringify(put.body.placement) === '{"weeks":[8]}', 'wishes: "Move to week 8" saves week 8');
    await page.locator('#wishRedraft').click();
    await page.waitForFunction(() => document.querySelector('#wishList li.wish')?.classList.contains('s-ok'), null, { timeout: 30000 });
    check(true, 'wishes: after drafting again the must-have is ✓ in week 8');
    check(!errors.length, 'wishes: no page errors ' + errors.join(' | '));
    await ctx.close();
  }

  // 6. Shared designs and one editor at a time (desktop). Starts read-only; a browser-saved design is offered to move.
  {
    const plan = newPlanState();
    const oldSaved = JSON.stringify([{ name: 'Old local draft', settings: { weeks: 9 }, insOrder: [], locks: {}, excluded: [], ids: [] }]);
    const { page, ctx, log, errors } = await open(browser, { plan, before: p => p.clock.install() });
    await page.evaluate(v => localStorage.setItem('rpzd-designs', v), oldSaved);
    await page.reload();
    await page.waitForSelector('#grid .cell', { timeout: 30000 });
    check(await page.evaluate(() => document.body.classList.contains('readonly')), 'designs: read-only to start');
    check(/No one else is editing/.test(await page.textContent('#editMsg')) && await visible(page, 'editStart'), 'designs: says no one is editing, offers Start editing');
    check(!(await visible(page, 'genBtn')) && !(await visible(page, 'saveDesign')) && await page.locator('#tssEnd').isDisabled(), 'designs: Generate, Save hidden and settings disabled while read-only');
    check(await visible(page, 'copyReddit') && await visible(page, 'loadDesign'), 'designs: copying and opening still offered read-only');
    await page.locator('#grid .cell').first().click();
    check(!(await page.locator('#lockBtn').isVisible()) && await page.locator('#detail svg.profile').count() > 0, 'designs: ride details show, without Lock / Move / Remove');
    check(!(await visible(page, 'moveOld')), 'designs: the move offer waits for Start editing');

    await page.locator('#editStart').click();
    await page.waitForSelector('#editStop', { state: 'visible' });
    check(log.some(x => x.path === '/planner/api/lock' && x.body?.op === 'take' && x.body.plan === 'rpz-30'), 'designs: Start editing takes the lock for rpz-30');
    check(!(await page.evaluate(() => document.body.classList.contains('readonly'))) && !(await page.locator('#tssEnd').isDisabled()), 'designs: editing enables the controls');
    check(await visible(page, 'moveOld') && /1 design is saved only in this browser/.test(await page.textContent('#moveOld')), 'designs: offers to move the browser-saved design');
    await page.locator('#moveOldBtn').click();
    await page.waitForFunction(() => document.getElementById('moveOld').hidden);
    check(plan.designs.length === 1 && plan.designs[0].name === 'Old local draft', 'designs: moved to the server in one call');
    check(await page.evaluate(() => localStorage.getItem('rpzd-designs')) === '[]', 'designs: … and no longer offered');

    await page.locator('#saveDesign').click();
    await page.waitForFunction(() => !document.getElementById('openInfo').hidden);
    const post = log.filter(x => x.path === '/planner/api/designs' && x.method === 'POST').pop();
    check(post && post.body.items[0].body.ids.length >= 36 && post.body.items[0].body.settings.weeks === 9, 'designs: Save sends the draft (36 rides + settings)');
    check(/Open: 9-wk draft A/.test(await page.textContent('#openInfo')) && await visible(page, 'deleteDesign'), 'designs: the saved design is now the open one');
    await page.locator('#saveDesign').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent === 'Saved');
    const put = log.filter(x => x.method === 'PUT').pop();
    check(put && put.body.baseVersion === 1 && plan.designs[1].version === 2, 'designs: Save again saves over it with the version it was opened at');
    check(await page.locator('#loadDesign option').count() === 3, 'designs: Open saved… lists both designs');

    // Someone else saved it meanwhile: refused, offered as a new design.
    plan.designs[1].version = 5; plan.designs[1].savedName = 'Clarisa';
    page.once('dialog', d => { check(/Clarisa saved a newer version/.test(d.message()), 'designs: a stale save says who saved since'); d.accept(); });
    await page.locator('#saveDesign').click();
    await page.waitForFunction(n => document.querySelectorAll('#loadDesign option').length === n, 4);
    check(plan.designs[2].name.endsWith('(mine)'), 'designs: … and saves yours as a new design instead');

    // Idle: after 5 minutes without a tap, the page gives the lock up and goes read-only.
    await page.clock.fastForward(6 * 60_000);
    await page.waitForFunction(() => document.body.classList.contains('readonly'), null, { timeout: 5000 });
    check(log.some(x => x.path === '/planner/api/lock' && x.body?.op === 'release') && plan.lock === null, 'designs: 5 idle minutes release the lock');
    check(/away for 5 minutes/.test(await page.textContent('#toast')), 'designs: … and says why');

    // Blake takes it: the page shows who, with no Start editing; once his lease lapses, Take over.
    plan.lock = { holder: 'Blake', live: true };
    await page.clock.fastForward(61_000);
    await page.waitForFunction(() => /Blake is editing/.test(document.getElementById('editMsg').textContent), null, { timeout: 5000 });
    check(!(await visible(page, 'editStart')), 'designs: "Blake is editing", no Start editing');
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: join(shots, 'designs-readonly-desktop.png') });
    plan.lock.live = false;
    await page.clock.fastForward(61_000);
    await page.waitForFunction(() => document.getElementById('editStart').textContent === 'Take over' && !document.getElementById('editStart').hidden, null, { timeout: 5000 });
    check(true, 'designs: after Blake goes quiet, Take over');
    await page.locator('#editStart').click();
    await page.waitForSelector('#editStop', { state: 'visible' });
    check(plan.lock?.holder === 'Jim', 'designs: Take over makes Jim the editor');

    // The Worker refuses a change (Blake took it in between): back to read-only with his name.
    plan.lock = { holder: 'Blake', live: true };
    await page.locator('#saveDesign').click();
    await page.waitForFunction(() => document.body.classList.contains('readonly'), null, { timeout: 5000 });
    check(/Blake is editing/.test(await page.textContent('#editMsg')), 'designs: a refused save switches to read-only and shows who is editing');

    // A fresh visit opens the newest saved design.
    log.length = 0;
    await page.reload();
    await page.waitForFunction(() => !document.getElementById('openInfo').hidden, null, { timeout: 30000 });
    check(/Open: .*\(mine\)/.test(await page.textContent('#openInfo')) && log.some(x => /^\/planner\/api\/designs\/\d+$/.test(x.path)), 'designs: a new visit opens the newest saved design');
    check(!errors.length, 'designs: no page errors ' + errors.join(' | '));
    await ctx.close();
  }
  // 7. Phone held sideways (iPhone 13 landscape): a thin header with ✨ / TSS / Zones chips and the ⚙ gear, each
  // opening a popup (one at a time; ✕ or a tap outside closes it); below, the grid left and the ride's details
  // right, each scrolling on its own. Portrait: the gear opens the full-screen settings, Done closes them.
  {
    const box = (page, sel) => page.locator(sel).boundingBox();
    const scrolls = (page, sel) => page.locator(sel).evaluate(el => { const before = el.scrollTop; el.scrollTop = 120; const moved = el.scrollTop > before; el.scrollTop = before;
      return moved && el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto'; });
    const { page, ctx, errors } = await open(browser, { device: devices['iPhone 13 landscape'] });
    await page.waitForSelector('#grid .cell', { timeout: 30000 });
    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    check(await gear.isVisible() && (await gear.textContent()).trim() === '⚙', 'sideways: the ⚙ gear (named "Settings") is in the header');
    for (const n of ['Wish list', 'Weekly TSS chart', 'Zone minutes by week']) check(await page.locator('header').getByRole('button', { name: n }).isVisible(), `sideways: "${n}" chip in the header`);
    check(!(await visible(page, 'settings')) && !(await visible(page, 'wishPanel')) && !(await visible(page, 'tssPane')) && !(await visible(page, 'zonePane')), 'sideways: settings, wish list and charts start closed');
    const [g, d] = [await box(page, '.gridpanel'), await box(page, '#detail')];
    check(g && d && g.x + g.width <= d.x + 1 && Math.abs(g.y - d.y) < 2 && d.width > 200, `sideways: grid left, details right, side by side (${Math.round(g?.width)} + ${Math.round(d?.width)} px)`);
    check(await scrolls(page, '.gridpanel'), 'sideways: the grid scrolls on its own');
    await page.screenshot({ path: join(shots, 'sideways-loaded.png') });

    // Tap a ride: its details fill the right pane; the grid stays uncovered.
    await page.locator('.gridpanel').evaluate(el => el.scrollIntoView());
    await page.locator('#grid .cell').nth(5).click();
    await page.waitForTimeout(300);
    const [g2, d2] = [await box(page, '.gridpanel'), await box(page, '#detail')];
    check(await page.locator('#detail svg.profile').count() > 0 && await page.locator('#detail [data-swap]').count() > 0, 'sideways: tapping a ride shows its details and Swap in alternatives on the right');
    check(g2.x + g2.width <= d2.x + 1 && await page.locator('#grid .cell').nth(5).isVisible() && !(await page.locator('#closeDetail').isVisible()), 'sideways: the details don\'t cover the grid (no bottom sheet, no Close)');
    check(await scrolls(page, '#detail'), 'sideways: the details scroll on their own');
    await page.screenshot({ path: join(shots, 'sideways-detail.png') });

    // The gear: settings as a popup over the page; ✕ closes, and so does a tap outside.
    await gear.click();
    check(await visible(page, 'settings') && await visible(page, 'popBack'), 'sideways: the gear opens Settings as a popup');
    const sb = await box(page, '#settings'), vp = page.viewportSize();
    check(sb.x > 0 && sb.x + sb.width < vp.width, 'sideways: the Settings popup sits over the page, not full screen');
    await page.screenshot({ path: join(shots, 'sideways-settings.png') });
    await page.locator('#settings .pop-x').click();
    check(!(await visible(page, 'settings')) && !(await visible(page, 'popBack')), 'sideways: ✕ closes Settings');
    await gear.click();
    await page.mouse.click(8, vp.height - 8);
    check(!(await visible(page, 'settings')), 'sideways: a tap outside closes Settings');

    // Chips: one popup at a time.
    await page.locator('header').getByRole('button', { name: 'Wish list' }).click();
    check(await visible(page, 'wishPanel') && await page.locator('#wishPanel h3').isVisible(), 'sideways: ✨ opens the wish list');
    await page.screenshot({ path: join(shots, 'sideways-wishes.png') });
    await page.locator('header').getByRole('button', { name: 'Weekly TSS chart' }).click();
    check(await visible(page, 'tssPane') && !(await visible(page, 'wishPanel')), 'sideways: TSS closes the wish list and opens the TSS chart');
    check(await page.locator('#tssPane #insChips').isVisible() && await page.locator('#tssChart svg').isVisible(), 'sideways: the TSS popup has the chart and the instructor shares');
    await page.screenshot({ path: join(shots, 'sideways-tss.png') });
    await page.locator('header').getByRole('button', { name: 'Zone minutes by week' }).click();
    check(await visible(page, 'zonePane') && !(await visible(page, 'tssPane')) && await page.locator('#zoneChart svg').isVisible(), 'sideways: Zones swaps in the zone chart');
    await page.screenshot({ path: join(shots, 'sideways-zones.png') });
    await page.locator('#zonePane .pop-x').click();
    check(!(await visible(page, 'zonePane')) && !(await visible(page, 'popBack')), 'sideways: ✕ closes the zone chart');
    check(!errors.length, 'sideways: no page errors ' + errors.join(' | '));
    await ctx.close();

    // Portrait iPhone: the gear opens the full-screen settings and Done closes them; desktop has no gear.
    const p = await open(browser, { device: devices['iPhone 13'] });
    await p.page.waitForSelector('#grid .cell', { timeout: 30000 });
    await p.page.getByRole('button', { name: 'Settings', exact: true }).click();
    const ps = await box(p.page, '#settings'), pv = p.page.viewportSize();
    check(ps.width >= pv.width - 1 && await visible(p.page, 'closeSettings') && !(await p.page.locator('#settings .pop-x').isVisible()), 'portrait: the gear opens Settings full screen, with Done');
    await p.page.locator('#closeSettings').click();
    check(!(await visible(p.page, 'settings')) && await visible(p.page, 'summaryPanel') && await p.page.locator('#summaryPanel #insChips').count() === 1, 'portrait: Done closes Settings; charts and instructor shares stay on the page');
    check(!p.errors.length, 'portrait: no page errors ' + p.errors.join(' | '));
    await p.ctx.close();
    const dk = await open(browser);
    await dk.page.waitForSelector('#grid .cell', { timeout: 30000 });
    check(!(await dk.page.getByRole('button', { name: 'Settings', exact: true }).isVisible()) && await visible(dk.page, 'settings') && !(await dk.page.locator('.ls-bar').isVisible()), 'desktop: settings stay a side column; no gear, no chips');
    await dk.ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
