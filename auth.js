// Sign-in and back-end calls. The same flow as the RPZ Challenges page (spinzalot/redditpz): Google or Discord
// proves who you are to rpz-worker's /rpz/api `signin`, which returns an RPZ session ("rpz1.…"). The session is kept
// under the same localStorage key as RPZ Challenges (same origin), so signing in on either page works for both.
// All checks happen in the Worker; this file only moves tokens around.

const WORKER = 'https://rpz-worker.spinzalot88.workers.dev';
const RPZ_API = WORKER + '/rpz/api';
const PLANNER_API = WORKER + '/planner/api';
export const GOOGLE_CLIENT = '971118752046-16hom4b3b76gqamdhhi7tjahdjb8ri59.apps.googleusercontent.com';
const DISCORD_CLIENT = '1574563901864157224';
const DISCORD_REDIRECT = 'https://spinzalot.github.io/rpzplanner/';
const TOKEN_KEY = 'rpzToken';
const CACHE_NAME = 'rpzplanner-catalog';

// A failed call: status 401 (signed out or expired), 403 (not a planner admin; body has riderId and name), others.
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `The server answered ${status}.`);
    this.status = status; this.body = body || {};
  }
}

function tokenExp(t) {
  try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).e * 1000; } catch (e) { return 0; }
}
// Only an RPZ session counts here (the beta may hold an old Google ID token under the same key).
export function loadToken() {
  try {
    const t = localStorage.getItem(TOKEN_KEY);
    return t && t.startsWith('rpz1.') && tokenExp(t) > Date.now() + 60000 ? t : null;
  } catch (e) { return null; }
}
function saveToken(t) { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) {} }

async function signIn(provider, proof) {
  const res = await fetch(RPZ_API, { method: 'POST', body: JSON.stringify({ action: 'signin', provider, ...proof }) });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) throw new ApiError(res.status, j);
  saveToken(j.data.session);
  return j.data.session;
}
export const signInWithGoogle = idToken => signIn('google', { idToken });

export function discordStart() {
  const nonce = Math.random().toString(36).slice(2);
  try { sessionStorage.setItem('rpzPlannerDiscord', nonce); } catch (e) {}
  location.href = 'https://discord.com/oauth2/authorize?client_id=' + DISCORD_CLIENT + '&response_type=code&scope=identify' +
    '&prompt=none&redirect_uri=' + encodeURIComponent(DISCORD_REDIRECT) + '&state=' + encodeURIComponent('pl-' + nonce);
}
// Back from Discord (?code=…&state=pl-<nonce>, or ?error=…): null when this isn't a Discord return,
// otherwise a promise of the session (rejects when cancelled or refused).
export function finishDiscord() {
  const q = new URLSearchParams(location.search);
  const m = /^pl-(\w+)$/.exec(q.get('state') || '');
  if (!m) return null;
  window.history.replaceState(null, '', location.pathname);
  let nonce = '';
  try { nonce = sessionStorage.getItem('rpzPlannerDiscord') || ''; sessionStorage.removeItem('rpzPlannerDiscord'); } catch (e) {}
  if (!q.get('code') || m[1] !== nonce) return Promise.reject(new Error('Discord sign-in was cancelled.'));
  return signIn('discord', { code: q.get('code'), redirectUri: DISCORD_REDIRECT });
}

export function signOut() {
  saveToken(null);
  try { window.google?.accounts.id.disableAutoSelect(); } catch (e) {}
}

async function plannerGet(path, token, headers = {}) {
  const res = await fetch(PLANNER_API + path, { headers: { Authorization: 'Bearer ' + token, ...headers } });
  if (res.status === 401) saveToken(null);
  return res;
}
async function failure(res) { return new ApiError(res.status, await res.json().catch(() => ({}))); }

// Am I on the planner list? → {allowed, riderId, name, snapshot}; throws ApiError (401, 403, …).
export async function me(token) {
  const res = await plannerGet('/me', token);
  if (!res.ok) throw await failure(res);
  return res.json();
}

// The class catalog. A copy is kept in the browser's Cache Storage under its ETag (snapshot + load time), and
// sent back as If-None-Match, so a repeat visit gets a 304 instead of the ~700 KB download.
// onProgress(text) is called with what's happening, for the loading screen.
export async function catalog(token, onProgress = () => {}) {
  let cache = null, saved = null, tag = null;
  try {
    cache = await caches.open(CACHE_NAME);
    saved = await cache.match(PLANNER_API + '/catalog');
    tag = saved?.headers.get('ETag') || null;
  } catch (e) { cache = null; }   // no Cache Storage (private mode, file://): download every time
  onProgress(tag ? 'Checking for newer class data…' : 'Downloading class data…');
  const res = await plannerGet('/catalog', token, tag ? { 'If-None-Match': tag } : {});
  if (res.status === 304 && saved) return { data: await saved.json(), fromCache: true };
  if (!res.ok) throw await failure(res);
  if (tag) onProgress('Downloading newer class data…');
  const text = await res.text();
  const data = JSON.parse(text);
  if (cache) {
    try {
      await cache.put(PLANNER_API + '/catalog', new Response(text, {
        headers: { 'Content-Type': 'application/json', ETag: res.headers.get('ETag') || '' },
      }));
    } catch (e) { /* storage full: next visit downloads again */ }
  }
  return { data, fromCache: false };
}

// ---------- wish list (/planner/api/prefs): shared by the designers, one list per program being designed ----------
// Every call answers with the fresh list: [{ id, raw, priority, target, placement, addedName, addedAt, updatedName, updatedAt }].
// Changes need the program's edit lock (below): without it the Worker answers 409 with body.notEditing and body.lock.
async function plannerSend(method, path, token, body) {
  const res = await fetch(PLANNER_API + path, {
    method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) saveToken(null);
  if (!res.ok) throw await failure(res);
  return res.json();
}
const prefsOf = p => p.then(j => j.prefs);
export const wishList = (token, plan) => prefsOf(plannerSend('GET', '/prefs?plan=' + encodeURIComponent(plan), token));
export const wishAdd = (token, plan, items) => prefsOf(plannerSend('POST', '/prefs', token, { plan, items }));
export const wishChange = (token, plan, id, change) => prefsOf(plannerSend('PUT', '/prefs/' + id, token, { plan, ...change }));
export const wishRemove = (token, plan, id) => prefsOf(plannerSend('DELETE', `/prefs/${id}?plan=${encodeURIComponent(plan)}`, token));

// ---------- shared designs (/planner/api/designs) and the edit lock (/planner/api/lock) ----------
// Design calls answer { designs: [{ id, name, version, createdName, createdAt, savedName, savedAt }] (newest first),
// lock }, plus `design` (with its body) when opening one and `saved: [{ id, version }]` after a save.
// lock: null (no one editing) or { name, mine, live, since, until, now }; live is false once the lease lapsed.
// A save over a design names the version it was based on; someone else's newer save → 409 with body.stale.
const q = plan => '?plan=' + encodeURIComponent(plan);
export const designList = (token, plan) => plannerSend('GET', '/designs' + q(plan), token);
export const designOpen = (token, plan, id) => plannerSend('GET', `/designs/${id}` + q(plan), token);
export const designAdd = (token, plan, items) => plannerSend('POST', '/designs', token, { plan, items });
export const designSave = (token, plan, id, baseVersion, change) => plannerSend('PUT', '/designs/' + id, token, { plan, baseVersion, ...change });
export const designRemove = (token, plan, id) => plannerSend('DELETE', `/designs/${id}` + q(plan), token);
// op: 'take' (start editing, or take over a lapsed lock), 'renew' (every minute while active), 'release'.
export const lockOp = (token, plan, op) => plannerSend('POST', '/lock', token, { plan, op });
// Leaving the page: a release that outlives it (keepalive). If the browser drops it, the lease lapses in 5 minutes.
export function lockReleaseOnExit(token, plan) {
  try {
    fetch(PLANNER_API + '/lock', { method: 'POST', keepalive: true,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ plan, op: 'release' }) }).catch(() => {});
  } catch (e) { /* the lease lapses on its own */ }
}
