// Browser check of the page: signed out, not on the list, expired sign-in, loading the catalog, the browser cache
// (a repeat visit gets a 304 and no download), drafting, the details panel, and desktop and phone screenshots.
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
async function open(browser, { mode = 'ok', token = TOKEN, device = { viewport: { width: 1280, height: 860 } }, context } = {}) {
  const ctx = context || await browser.newContext(device);
  const log = [], errors = [];
  await ctx.route(/fonts\.(googleapis|gstatic)\.com|accounts\.google\.com/, r => r.abort());
  await ctx.route('https://rpz-worker.spinzalot88.workers.dev/**', async route => {
    const req = route.request(), url = new URL(req.url());
    const h = await req.allHeaders();
    log.push({ path: url.pathname, inm: h['if-none-match'] || null, auth: h['authorization'] || null });
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag', 'Access-Control-Allow-Headers': 'Authorization, If-None-Match' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status, body, extra = {}) => route.fulfill({ status, headers: { ...cors, 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body) });
    if (mode === 'expired') return json(401, { ok: false, error: 'SIGNIN_EXPIRED' });
    if (mode === 'denied') return json(403, { ok: false, error: 'Not a planner admin.', riderId: 'google:12345', name: 'Pat Rider' });
    if (url.pathname === '/planner/api/me') return json(200, { ok: true, allowed: true, riderId: 'discord:1', name: 'Jim', snapshot: '2026-11-17 23:00:03' });
    if (url.pathname === '/planner/api/catalog') {
      if (h['if-none-match'] === ETAG) return route.fulfill({ status: 304, headers: { ...cors, ETag: ETAG } });
      return route.fulfill({ status: 200, headers: { ...cors, 'Content-Type': 'application/json', ETag: ETAG }, body: catalogText });
    }
    return json(404, { ok: false, error: 'Not found' });
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|net::|Failed to load resource/.test(m.text())) errors.push(m.text()); });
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
    check(topics.length === 14 && (await openIds()).length === 0, `${name}: header ? opens Help with all ${topics.length} topics collapsed`);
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
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
