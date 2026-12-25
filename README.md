# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball commentary, over predictions, fan chat and "Ask the match". An always-on simulated match (`demo`) bowls a ball every 2.5 seconds and loops forever.

- Live link: _add after deploying_
- How it works and why: [ARCHITECTURE.md](ARCHITECTURE.md)

## Run it

Needs Node 20 or later. Nothing else: with no `DATABASE_URL`, it uses an embedded Postgres saved in `.data/`.

```bash
npm install
npm run dev        # web on http://localhost:5180, API on :4000
```

Production build:

```bash
npm run build
npm start          # everything on http://localhost:4000
```

Settings are listed in [.env.example](.env.example). Copy it to `.env`. AI features need at least one of `GROQ_API_KEY`, `GEMINI_API_KEY` or `OPENROUTER_API_KEY`; without a key the app still works, using hand-written commentary, keyword question matching and the word-list chat filter.

## Test logins

Set `SEED_FAN_PASSWORD` and `SEED_ADMIN_PASSWORD`; the accounts are created at startup.

| Role | Email | Password |
|---|---|---|
| Fan | `fan@krikbuzz.test` | _add after deploying_ |
| Admin | `admin@krikbuzz.test` | _add after deploying_ |

The admin's only extra power is starting a simulation.

## Tests

```bash
npm test                    # unit, contract and realtime tests, no setup needed
docker compose up -d
npm run test:scale          # two instances on real Postgres and Redis
npm run load -- https://your-app.example.com 50 30    # 50 fans against a running server
```

## API

Errors look like `{ "error": { "code": "over_locked", "message": "..." } }`.

| Endpoint | Notes |
|---|---|
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup`, `/login` | `{ token, user }`. Send `Authorization: Bearer <token>` |
| `GET /api/matches`, `/api/matches/:id` | |
| `GET /api/matches/:id/balls?since=<seq>` | Every ball after `seq` |
| `WS /ws?matchId=<id>&since=<seq>` | Missed balls in order, then live ones. Without `since`, live only |
| `POST /api/matches/:id/predictions` | `{ innings, over, bucket }`. Overs count from 1. `409` if the over has started or you already predicted it |
| `GET /api/matches/:id/leaderboard` | All games of the match; `?game=<n>` for one |
| `POST /api/matches/:id/chat` | `{ text }`. `429` over 5 in 10 s, `422` if blocked |
| `POST /api/matches/:id/ask` | `{ question }` → `{ answer, answered }` |
| `POST /api/matches/:id/simulate` | Admin only. Starts `derby`; `demo` is always live |

In a ball, `over` counts from 1 and `ball` is the legal ball of that over, so `over: 13, ball: 3` is shown as 12.3.

## Feature status

| | Status |
|---|---|
| M1 Auth and roles | Done |
| M2 Live feed and scoreboard | Done |
| M3 Realtime with replay | Done |
| M4 Predictions and leaderboard | Done |
| M5 Fan chat | Done |
| M6 AI commentary and Ask | Done. Tested on Groq with `gpt-oss-20b` and `gpt-oss-120b`; needs an API key |
| M7 Product quality | Done |
| G1 Two instances with Redis | Done |
| G2 Innings summary | Done |
| Bonus: offline PWA, wicket push, voice Ask | Done. Voice needs a browser with speech recognition, such as Chrome |

## Known limits

- Only the last 4 games of `demo` keep their balls. A client that asks for something older gets everything still stored.
- Free AI tiers cannot write a new line for every ball around the clock (about 34,500 balls a day). See "AI commentary" in ARCHITECTURE.md for what happens instead.
- Teams, players and matches are invented.

## Deploy

One container serves the web app, API and WebSocket. [render.yaml](render.yaml) sets it up on Render.

1. Create a Postgres database. Use one with no monthly compute cap: the simulator writes every 2.5 seconds, so the database never idles. (Neon's free plan would run out partway through a month. Supabase works; use its session pooler URL.) Put it in the same region as the app.
2. On Render: New, Blueprint, pick this repository, and fill in the values it asks for.
3. Render's free plan stops a service after 15 minutes with no traffic, and waking takes about a minute. Use a paid instance, or an uptime monitor on `/api/health`.
4. Run the load check above against the live link.

## AI usage log

| Where | How AI was used |
|---|---|
| Building the project | Written with Claude Code (Claude Opus 5.6) from the problem statement: design, server, web client, tests and docs. _Add what you reviewed, changed or rewrote._ |
| In the app: commentary | A model writes lines from the facts of each ball; every line is checked in code before use |
| In the app: Ask the match | A model turns a question into a lookup; the server computes and writes the answer |
| In the app: chat moderation | A model judges messages that the word list does not catch |
| In the app: innings summary | A model writes a headline and 3 highlights, each checked against its own fact |
