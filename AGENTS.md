# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository.

## Goal & audience

A local, single-user dashboard for following **MLB and MiLB prospects**. Users can
maintain a personal watchlist, summarize recent hitting and pitching performance,
compare Baseball America and MLB prospect rankings and scouting grades, and use
Fantrax roster data to see ownership and availability.

The immediate purpose is to give the maintainer a fast, trustworthy view of minor
league players without moving personal credentials or watchlist data to a hosted
service. Favor correctness, clear source attribution, and a compact interface over
unnecessary platform complexity.

## Tech-stack constraints

- **Node.js ES modules** + **vanilla JavaScript** + **static HTML and pure CSS**.
- The backend is the dependency-free `server.js`, built on Node's HTTP, filesystem,
  URL, test, and native fetch APIs.
- The browser app is served directly from `public/`. There is **no build step**,
  frontend framework, bundler, transpiler, or runtime CDN dependency.
- **No new libraries, modules, frameworks, or dependencies** — including no build
  tools, bundlers, CSS frameworks, databases, or npm packages — **unless the
  maintainer (Todd) gives explicit permission.** Solve problems with the existing
  stack first. If a dependency is genuinely warranted, ask before adding it.
- Preserve the local, single-process architecture unless Todd explicitly approves
  a broader deployment or persistence model.

## Style rules

- Design tokens for spacing, type, color, radius, and shadows live at the top of
  `public/styles.css`. Reuse those variables instead of scattering new values.
- Keep both explicit and system-driven light/dark themes working.
- Preserve the compact desktop-first tables while retaining the existing responsive
  behavior for narrow screens.
- Keep external data escaped when rendered into HTML. Do not trade safety or
  accessibility for terser rendering code.

## Data pipeline

The application reads live player and game data from MLB, joins it with prospect
rankings and Fantrax ownership, and caches expensive requests in memory. Avoid
reintroducing per-player request fan-out where a batched endpoint is available.

### Personal app state

`data/app-state.json` contains the maintainer's watchlist and filters.

- It is runtime data and is **never committed**.
- `data/app-state.example.json` is the sanitized schema example.
- When state fields change, update server defaults and sanitization, frontend
  defaults and serialization, and the example file together.
- Continue validating and sanitizing all state accepted by write endpoints.

### Prospect ranking snapshots

The checked-in `data/top100.json`, `data/mlb-top100.json`, `data/ba-draft.json`, and
`data/mlb-draft.json` files are last-known-good snapshots generated from their named
providers. The server refreshes them from live sources and falls back to them when a
provider is unavailable.

- Do not invent, manually reorder, or silently correct provider rankings.
- Keep source URL, season, fetch time, and detected update metadata intact.
- Provider formats can change. Parser fixes require a representative regression test.
- MLB `prospectBio` arrays contain historical reports oldest-first. Display the
  last/current valid scouting report, with safe fallback behavior.
- Do not replace checked-in snapshots unless the task specifically calls for a refresh.

## External services & secrets

- **MLB Stats API:** player profiles, teams, rosters, and game logs.
- **MLB data GraphQL:** player search and prospect rankings/scouting reports.
- **Baseball America:** authenticated rankings and scouting reports.
- **Fantrax:** leagues, rosters, ownership, and eligibility context.

Provider URLs, season slugs, and public IDs are configuration, not secrets. Cookies,
user secret IDs, access tokens, and API keys are secrets.

- Keep credentials in ignored `.env` or local `.ini` files. Only sanitized placeholders
  belong in `.env.example` or `*.example.ini`.
- Never expose secrets through frontend code, responses, logs, fixtures, snapshots,
  diagnostic output, or committed history.
- Preserve the local-request and same-origin checks around Baseball America credential
  updates. Submitted BA credentials remain server-side and in memory only.
- If a secret may have been disclosed, stop and tell Todd so it can be rotated before
  publishing further history.

## Correctness rules

- Keep provider-specific parsing isolated and fail safely when upstream formats change.
- Preserve request order and report missing player IDs rather than silently dropping them.
- Keep player matching ID-first, with normalized common-name matching only as fallback.
- Keep browser and server state schemas compatible.
- Update `README.md` and `.env.example` whenever setup or configuration changes.
- Do not weaken cache fallback behavior merely to hide stale-data indicators; surface
  source errors and staleness honestly in the UI.

## Project layout

```text
server.js                    HTTP server, API routes, external adapters, parsers, caching
public/
  index.html                 app shell, navigation, tables, dialogs
  app.js                     browser state, API calls, rendering, interactions
  styles.css                 design tokens, themes, responsive presentation
  favicon.svg / favicon.png  app icons
config/
  eligibility.json          non-secret Fantrax eligibility thresholds
data/
  app-state.json             ignored personal watchlist and filters
  app-state.example.json     sanitized state schema
  top100.json                Baseball America Top 100 snapshot
  mlb-top100.json            MLB Top 100 snapshot
  ba-draft.json              Baseball America draft snapshot
  mlb-draft.json             MLB draft snapshot
test/
  top100-parser.test.mjs     parser, mapping, snapshot, and availability tests
.env.example                 sanitized environment-variable template
```

## Verification

For code changes, run the checks relevant to the files touched. The default full
verification is:

```bash
node --check server.js
node --check public/app.js
npm test
```

Do not claim completion while relevant tests are failing. If a check requires an
unavailable external service or credential, report that limitation explicitly.
