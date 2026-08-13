# Minor Leaguers

Track MiLB players and roll their game logs up into quick date-range summaries.

## Run locally

```bash
npm start
```

Then open `http://localhost:3000`.

App state is persisted on the server in `data/app-state.json`. This per-user file is ignored
by Git; see `data/app-state.example.json` for its sanitized shape.

## Configuration and secrets

Copy `.env.example` to `.env` and put local credentials there. The server loads `.env`
when started with `npm start`. Currently supported credentials are:

- `FANTRAX_USER_SECRET_ID`
- `BA_COOKIE` and its matching `BA_USER_AGENT`

Do not place credentials in source files, browser-side JavaScript, or files under `data/`.
Local `.env` variants and `.ini` files are ignored; sanitized `.env.example` and
`*.example.ini` templates may be committed. The Baseball America access form keeps a
submitted cookie in server memory only and does not persist it to source or app-state JSON.

## What it does

- Add players by name, MiLB player URL, or MLBAM player ID
- Persist your watchlist and filters in `data/app-state.json`
- View hitting or pitching summaries for:
  - Yesterday
  - Last 3, 7, 14, or 30 days
  - Season to date
  - A custom date range
- Pull live MiLB game-log data through MLB's public stats API
