# RPZ Planner: launch prompts

**Before session 1:** create the public GitHub repo `spinzalot/rpzplanner` (empty is fine). Upload this whole bundle into a `handoff/` folder in it, using GitHub's "Add file → Upload files". Both sessions read the handoff from there.

Run the sessions in order. Paste each prompt as the first message of a new Code session.

---

## Session 1: backend in rpz-worker (D1, refresh script, API)

```
We're adding the RPZ Planner (program designer) backend to this repo, rpz-worker, as a new planner module in the same Worker. Its front end will live in a separate public repo, spinzalot/rpzplanner, served at https://spinzalot.github.io/rpzplanner.

Read first:
1. This repo's CLAUDE.md, MERGE.md and FEATURES.md, and follow their conventions (folder layout that mirrors Sean's sourdoughrides structure, how routes, migrations and the existing sign-in work).
2. handoff/HANDOFF.md in the spinzalot/rpzplanner repo. It's the full spec: data contract, D1 design, access rules, refresh process. handoff/scripts/extract.py there shows the SQL against Sean's database.

Goal for this session: port what exists. No new planner features.

Steps:
1. Check what already exists. List my D1 databases and their tables (wrangler d1 list, then sqlite_master per database), and tell me whether any of Sean's class data is already loaded anywhere. Don't change anything yet.
2. Propose the plan (file layout under the planner module, D1 schema and migration, endpoints, allowlist, caching) and wait for my OK.
3. Then build:
   - A new D1 database bound as PLANNER_DB, with migrations for planner_classes, planner_programs, planner_program_rides, planner_meta, planner_admins.
   - scripts/refresh-planner.mjs: reads a local copy of Sean's SQLite database (read-only) and writes batched SQL, then applies it with wrangler d1 execute (with a --local or --remote option). It must run in Windows PowerShell on my IdeaPad: Node only, no bash-only syntax. Prefer node:sqlite (Node 22.5+); fall back to better-sqlite3 if needed. Print row counts and the snapshot date.
   - GET /planner/api/catalog, returning exactly the JSON shape in HANDOFF.md, cached by snapshot (Cache API + ETag), and logging D1 rows read per build.
   - GET /planner/api/me, returning whether the signed-in user is on the planner allowlist.
   - Access: reuse the existing sign-in. Every /planner/api/* route returns 401 when signed out and 403 when not in planner_admins. Allow CORS from https://spinzalot.github.io.
4. Test locally with wrangler dev and a local D1. Add a FEATURES.md entry and a short usage/cost note (rows read per catalog build, expected requests per day), since Sean wants that with every merge request.

Rules:
- Never commit Sean's database, any extract of it, or generated SQL with real data. Add them to .gitignore.
- Ask me before creating the remote D1 database, loading real data into it (I'm still confirming hosting permission with Sean), or deploying.
- I'll give you the planner_admins user IDs for me, Sean, Blake and Clarisa when we get there.
```

---

## Session 2: front end in spinzalot/rpzplanner

```
We're moving the RPZ Planner (program designer) page into this repo, spinzalot/rpzplanner, served by GitHub Pages at https://spinzalot.github.io/rpzplanner. Its backend is the planner module in my rpz-worker repo (built in the previous session).

Read first: handoff/HANDOFF.md (the full spec) and handoff/src/engine.js plus handoff/src/ui.html (the current working page). Also look at how my RPZ Challenges front end (repo spinzalot/redditpz) signs in and calls rpz-worker, and reuse that approach.

Goal: port what exists. Same features, same look, same engine behavior.

Steps:
1. Propose the file layout (e.g. index.html, engine.js as an ES module, app.js, styles.css; no build step unless there's a good reason) and wait for my OK.
2. Port the page:
   - Load engine.js as a module instead of inlining it.
   - Replace the "Load class data…" file picker and the rpzd-data localStorage cache with: sign in, then call /planner/api/me, then GET /planner/api/catalog. Cache the catalog in the browser keyed by its snapshot, so repeat visits skip the download. Show clear signed-out, not-allowed and loading states.
   - Keep everything else working as listed in HANDOFF.md under "UI features to keep working".
3. Move handoff/scripts/test.mjs to tests/ and make it run against a catalog JSON fetched from the API or saved locally (never committed). Confirm the rpz-28 re-draft still behaves as before.
4. Check it on a desktop-sized and a phone-sized screen before calling it done.
5. Enable GitHub Pages for the repo (or tell me the clicks), and add a short README.

Rules:
- This repo is public: no class data, no database copies, no secrets.
- Ask me before pushing to main or changing anything in rpz-worker.
```
