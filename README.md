# RPZ Planner

The RPZ Program Designer drafts 6- and 9-week redditPZ Programs for the program designers. Page:
**https://spinzalot.github.io/rpzplanner/**

The page is static, with no build step: GitHub Pages serves the files as they are. The class data comes from the
`planner` module of [rpz-worker](https://github.com/spinzalot/rpz-worker) (`/planner/api`) after sign-in. Drafting
runs in the browser, because a draft takes 0.3–2 s of CPU.

**This repo is public: no class data, no database copies, no secrets.** `.gitignore` keeps `.local/`, `*.db`,
`*.sqlite`, `designer-data*.json` and `catalog*.json` out.

## Files

| File | What |
|:-|:-|
| `index.html` | The page's markup |
| `help.html` | Help text: collapsible topics (ids `h-…`) shown in the planner's Help screen by the ? buttons; also opens on its own |
| `styles.css` | Styles (Peloton's zone colors, light and dark) |
| `engine.js` | The drafting engine (ES module, no dependencies). Its behavior is checked by `tests/engine-regression.mjs`; with a wish list it also places must-haves, scores wishes and writes the report (`wishReport`) |
| `prefs.js` | The wish list's reader: plain-language lines → classes from the catalog, by rules (no AI); asks when unsure (ES module, no dependencies) |
| `app.js` | The page (bump `PAGE_VERSION` and the `?v=` in index.html's script tag together on each release, so phones fetch the new code; Help shows the version): settings, wish list, drafts (plus an As run tab when re-drafting a past Program), charts, grid (Details or Graphs tiles), details, editing, export, shared designs and the edit lock (read-only unless you're the editor) |
| `apple-touch-icon.png`, `favicon.svg` | Home-screen and tab icon: a 9-week program as zone-colored bars |
| `auth.js` | Sign-in (Google or Discord, through rpz-worker), the catalog's browser cache, and the wish list's calls |
| `tests/` | Engine regression test, browser smoke test, catalog download |
| `handoff/` | The original spec (`HANDOFF.md`), single-file page and scripts, kept for reference |

## Sign-in and access

The page uses the same sign-in as RPZ Challenges. Google or Discord proves who you are to `/rpz/api` `signin`,
which returns an RPZ session. The session is stored under the same browser key as RPZ Challenges, so signing in on
either page signs you in on both.

The Worker checks every `/planner/api` request against its `planner_admins` list. Someone who isn't on the list
sees their name and rider id, to send to Jim. To add them, see rpz-worker's `docs/planner/PLANNER.md`.

The class data (about 700 KB) is kept in the browser's Cache Storage under the catalog's version. Each visit asks
the Worker whether that copy is still current, and only downloads again after a data refresh. Saved designs and
the wish list are kept in the Worker per Program (`/planner/api/designs`, `/prefs`), and one designer edits a
Program at a time (`/planner/api/lock`; rpz-worker's `docs/planner/PLANNER.md`).

## Tests

The tests need a catalog file. It's RPZ's class data, so keep it in `.local/` and never commit it. To get one,
sign in on the live page, run `localStorage.rpzToken` in the browser console and copy the value. Then run:

```
RPZ_TOKEN=rpz1.… node tests/fetch-catalog.mjs              # saves .local/catalog.json
```

In PowerShell, set the token first with `$env:RPZ_TOKEN="rpz1.…"`.

```
node tests/engine-regression.mjs .local/catalog.json rpz-28   # re-drafts rpz-28 as of its start date, compares
node tests/ui-smoke.mjs .local/catalog.json                    # Playwright, fake API: sign-in states, cache, desktop + phone (upright and sideways), wish list
node tests/wish-list.mjs .local/catalog.json                   # wish list with real classes: reader, must-haves, avoids, report
node tests/graph-tiles.mjs                                     # Details | Graphs switch, on a made-up catalog (no download needed)
```

`ui-smoke.mjs` needs Playwright (`npm i --no-save playwright` and `npx playwright install chromium`). It saves
screenshots to `tests/screenshots/`, which is git-ignored.

To try the page locally, serve the folder with any static server, for example `npx serve .` or
`python -m http.server`. ES modules don't load from `file://`. Sign-in only works on
https://spinzalot.github.io: Google and Discord accept only that address, and the Worker allows only that origin.

## GitHub Pages

Settings → Pages → Build and deployment → Source: **Deploy from a branch**, Branch: **main**, folder **/ (root)** →
Save. `.nojekyll` makes Pages serve the files as they are, without Jekyll.
