# RPZ Planner: handoff notes

The RPZ Planner (also called the Program Designer) drafts 6- and 9-week redditPZ programs for the program designers, Blake and Clarisa. It started as a single private claude.ai page that loaded a JSON file. These notes cover everything needed to move it to:

- **Front end:** new public repo `spinzalot/rpzplanner`, served by GitHub Pages at https://spinzalot.github.io/rpzplanner
- **Back end:** a `planner` module inside the existing `rpz-worker` repo (same Worker as RPZ Challenges), with its **own D1 database** bound as `PLANNER_DB`
- **Later:** it folds into sourdoughrides.com as the Programs planner page, likely replacing Sean's simpler builder

First goal: **port what exists**, with no new features.

## What's in this bundle

| Path | What it is |
|:-|:-|
| `src/engine.js` | The drafting engine. Plain ES module, no dependencies, runs in the browser. **Keep it in the browser**: a full draft takes about 0.3–2 s of CPU, far beyond the Worker free tier's ~10 ms per request. |
| `src/ui.html` | The whole page (HTML, CSS, JS). The `/*__ENGINE__*/` placeholder is where `build.mjs` inlines the engine. In the new repo, prefer loading `engine.js` as a module and drop the inlining. |
| `scripts/build.mjs` | Old single-file build (inlines the engine). Reference only. |
| `scripts/test.mjs` | Re-drafts a past program using only data available before it started, and compares with what the designers picked. Keep this as the engine's regression test. |
| `scripts/extract.py` | The old SQLite → `designer-data.json` extractor. **Reference for the SQL and type mapping**; the new refresh script replaces it (Node, writes to D1). |

**Not included, on purpose:** Sean's database and `designer-data.json`. That's a copy of Sean's production data, so it must never be committed to a public repo. Add `*.db`, `*.sqlite`, `designer-data*.json` and the refresh script's output folder to `.gitignore`.

## Access and data rules

- **Who:** only Jim, Sean, Blake and Clarisa. Use a `planner_admins` allowlist in `PLANNER_DB`, keyed by the user IDs rpz-worker's existing sign-in (Discord or Google) already produces. Check it on **every** `/planner/api/*` request; return 401 when not signed in and 403 when not on the list.
- **Public repo:** the page code has no data in it. Everything else comes from the Worker after sign-in.
- **CORS:** allow `https://spinzalot.github.io`, the same way the RPZ Challenges page is allowed.
- **Sean's permission:** Jim is confirming with Sean that his class database can be hosted and refreshed from Jim's Cloudflare account. Load real data into D1 only once Jim says that's done; until then, build and test against a local D1.

## The data contract (keep it, so the page barely changes)

The page and engine expect one object. Serve exactly this shape from `GET /planner/api/catalog`:

```
{
  version: 2,
  snapshot: "2026-11-17 23:00:03",          // newest updated_at in Sean's peloton_rides
  classes: [{
    id: "<peloton class id>",                // peloton_rides.external_id
    title, instructor, min,                  // min = round(duration_seconds / 60)
    type: "PZE|PZ|PZMax|PZR|ProC|FTP|Other",
    aired: "YYYY-MM-DD",
    tss,                                     // estimated_tss (may be null)
    zoneSec: [z1..z7] | null,                // seconds in each zone, from Peloton's targets
    seg: [start, end, zone, start, end, zone, ...] | null,   // zone-target segments, seconds
    purged: bool, lang
  }],
  programs: [{
    slug: "rpz-28", name, start: "YYYY-MM-DD",
    days: ["Mon","Wed","Thu","Sat"], weeks,
    rides: [{ week, day, id }]               // in order; week/day from sort_order and ride_days
  }]
}
```

About 1,500 classes and 29 programs: roughly 700 KB as JSON, about 150 KB gzipped.

### Where each field comes from in Sean's database (see `extract.py`)

| Field | Source |
|:-|:-|
| classes | `peloton_rides` (+ `instructors` on `primary_instructor_id`, + `ride_types` on `ride_type`) |
| type | `Pro Cyclist` ride type → `ProC`; title contains `FTP` → `FTP`; `Low Impact` / `Warm Up Ride` → `Other`; else `pz_ride_type` 1 PZ, 2 PZE, 3 PZMax, 4 PZR |
| zoneSec | `peloton_ride_time_in_zone` (`ride_id`, `zone` 1–7, `total_seconds_in_zone`) |
| seg | `peloton_instructor_cues` where `segment_type = 'power_zone'`: `start_offset`, `end_offset`, `power_zone_lower`, ordered by `parent_ride_id, start_offset` |
| programs | `custom_program` (`friendly_name` = slug, `ride_days` = comma-separated day numbers, 0 = Sun) + `custom_program_rides` ordered by `sort_order` |

Known data quirks:
- **`language` is `english` on every row,** including Erik's and Charlotte's German classes. Don't use it for anything yet.
- **Class time offsets start at 60 s,** because of the pre-roll. A 45-minute class runs from 60 to 2,760.
- **About 15 classes have big gaps in their targets.** The engine flags them as partial data.

## Suggested D1 design (`PLANNER_DB`)

- `planner_classes`: one row per class; `zone_sec` and `seg` stored as JSON text
- `planner_programs`, `planner_program_rides`
- `planner_meta`: snapshot timestamp, load time, row counts
- `planner_admins`: the allowlist

The catalog endpoint assembles the JSON above and should be **cached by snapshot** (Cache API, with an ETag equal to the snapshot), so normal use reads D1 rarely. Sean asks for usage and D1 cost numbers with every merge request, so log rows read per catalog build.

**Later, on sourdoughrides:** the same `/catalog` contract would be served straight from Sean's own database, with no sync. Keep every planner data read behind that one endpoint.

## Refresh process (runs on Jim's Windows IdeaPad)

One command, roughly `node scripts/refresh-planner.mjs path\to\sean-copy.db`:
1. Open Sean's SQLite copy, read-only. Use Node's built-in `node:sqlite` on Node 22.5+, or `better-sqlite3`.
2. Write SQL files: create the tables if missing, then replace all rows, batched to stay under D1's statement-size limits.
3. Apply with `wrangler d1 execute PLANNER_DB --remote --file ...`, or `--local` for testing.
4. Print row counts and the snapshot date.

It must work in Windows PowerShell, so use Node paths and no bash-only syntax.

## How the engine works (don't change behavior while porting)

**Program shape (defaults, from rpz-25 to rpz-28)**
- **Schedule:** 4 rides a week on Mon/Wed/Thu/Sat. Lengths are 45/45/45/60, with 75- and 90-minute Saturdays in weeks 7–8 of 9-week programs.
- **Endurance weeks** (all PZE) are weeks 1, 5 and 9 in a 9-week program, and weeks 1 and 6 in a 6-week one. Wednesday is always PZE.
- **Weekly TSS:** endurance weeks are about 168; build weeks ramp linearly from about 190 to 235. Each week's target is split across the days by expected TSS per minute for each class type.

**Scoring and search**
- **Slot score (0–100):** a weighted mix of length fit, a TSS fit bell curve (±12%), type weight, newness (halves every 24 months), and freshness (minimum gap of 4 programs before reuse).
- **Program objective:** the sum of slot scores minus penalties for instructor balance (by **minutes**: each 45 minutes off target costs like one ride), back-to-back instructors, weekly TSS error, type-mix limits, per-week instructor caps, and overlap with other drafts.
- **Search:** greedy fill of the hardest slots first, then simulated annealing (20k iterations) with replace and swap moves. Locked slots never move. Drafts B and C use different seeds plus an overlap penalty. The same seed always gives the same draft.

**Zone rules for untargeted time** (`zoneProfile`)
- **Warm-up, first 10 minutes, gaps of 60 s or more:** spin-up blocks at the instructor's effort/recovery pattern (Matt 30/15; Denis, Charlotte and everyone else 30/30). Effort is split 50/50 Z2/Z3 and recovery is Z1.
- **Warm-up gaps under 60 s** (Christian's style): all effort, split 50/50 Z2/Z3.
- **After the last target:** Z1 (cool-down).
- **Anything else** is "no target". More than 180 s of it flags the class as partial data, and the engine won't auto-pick it.

**UI features to keep working**
- **Drafting:** A/B/C drafts, settings (including "Design as of" to re-draft a past program), the instructor-share list with "Match last 6 months" and "Shares from order", and the spin-up pattern table.
- **Charts:** weekly TSS vs target; weekly zone minutes (Z7 at the bottom, Z1+Z2 together on top, easy % inside, gray "no target" cap); the instructor mix line; the 80% easy-time guidance.
- **Grid:** weeks × Mon/Wed/Thu/Sat on desktop and phone, with first names, type chip, minutes, TSS, zone bar, prior-use badge, ◐ partial-data mark, 🔒 locks, and amber mismatch outlines.
- **Details panel:** zone bar and minutes, class graph drawn from `seg` (lighter bars for estimated spin-ups and cool-down), score parts, reasons, Lock / Move / Remove, and 10 ranked alternatives with Swap in.
- **Editing:** tap-to-move or drag-to-swap, Remove with an undo message, Delete key, Ctrl/⌘-Z, a 40-step undo history, and the "Removed from this design" list with Restore.
- **Export and saving:** copy class IDs, copy Reddit post (with easy-riding guidance), and saved designs in localStorage (stays local for now).
- **Zone colors (Peloton's current palette):** Z1 `#8483ee`, Z2 `#63b4f0`, Z3 `#65d1a7`, Z4 `#b1d649`, Z5 `#f0c850`, Z6 `#e98e4d`, Z7 `#dc4f57`. Text on zone colors uses `--on-zone: #14232b`.

## What changes in the page during the port

1. **Loading:** replace the "Load class data…" file picker and the `rpzd-data` localStorage cache with sign-in, then `GET /planner/api/catalog`. Keep the browser cache keyed by snapshot, so repeat visits skip the download. Show clear states for signed out, not on the allowlist, and loading.
2. **Engine:** load `engine.js` as `<script type="module">` instead of inlining it.
3. **Sign-in:** reuse the RPZ Challenges sign-in flow and session handling, without duplicating auth logic.
4. **Everything else:** unchanged.

## Back burner (not in this port)

- **Shared saved designs** in D1, so Blake and Clarisa can open each other's drafts.
- **Must-include list:** plain-language notes like "CVV 60 from Oct Sat" matched to classes, with confirmation, guaranteed a spot.
- **Real class languages:** German vs. English, from Sean or a Peloton console script.
- **Custom audio-mix indicator:** older classes without the Custom slider, which matters for Olivia and Erik. The cutoff date is unknown.
- **Decided against:** a CTL ramp-rate warning. Past programs peak at 2.2 CTL points a week, far below the 5–8 guideline.
