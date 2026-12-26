# Architecture

```mermaid
flowchart LR
  subgraph Phone[Web client, React PWA]
    UI[Scoreboard, feed, chat, predictions, Ask]
    MC[MatchClient: lastSeq, reconnect, offline copy]
  end
  subgraph Node[Node instance, one or more]
    API[Express API]
    HUB[WebSocket hub]
    RUN[Runner and simulator]
    MEM[MatchStore: recent balls in memory]
    AI[AI: commentary, ask, moderation, summary]
  end
  PG[(Postgres)]
  RD[(Redis, optional)]
  LLM[Groq, Gemini or OpenRouter]
  UI --> API
  MC <-->|/ws?since=seq| HUB
  RUN -->|1. save ball, score over| PG
  RUN -->|2. add| MEM --> HUB
  RUN -->|3. publish| RD -->|other instances| MEM
  RUN -.->|4. after the ball is out| AI -.-> LLM
  API --> PG
  AI -.->|line replaces the first one| HUB
```

One Node process serves everything. `shared/cricket.ts` holds the scoring rules as a function that applies one ball to the match state. The simulator, the API and the browser all use it, so they cannot disagree about the score.

## Life of a ball

1. The runner that holds the match's lease invents the next delivery from the current state.
2. One transaction updates the match row (`seq`, current over, lease), inserts the ball, and, if the over ended, scores its predictions.
3. The ball is added to memory and sent to every connected fan. It is turned into JSON once, not once per fan.
4. It is published to Redis for other instances.
5. Only then does slow work start: AI commentary, push alerts, innings summary. None of it can delay a ball.

A ball is never sent before it is stored, so a fan cannot see one that a crash then loses.

## How a reconnecting fan gets missed balls

The client remembers the `seq` of the last ball it applied and reconnects with `?since=<seq>`. The server sends the balls after it from memory, then adds the socket to the live set. Those two steps run in one synchronous block. Node runs one thing at a time, so no ball can arrive in between: no gap. Each socket also has a cursor and skips any `seq` it has already sent: no repeats.

The client also handles connections that die silently, which is common on phones. If nothing arrives for 12 seconds during a live match it reconnects, with random back-off so a restarted server is not hit by everyone at once.

## Predictions

"Locked when the over starts" is enforced in the database, not by a timer. The transaction that bowls the first ball of an over updates `cur_over` and holds a lock on the match row. A prediction reads that row with `FOR SHARE`, so one waits for the other and the answer is always exact, on any number of instances.

- One prediction per fan per over is a `UNIQUE` constraint.
- Scoring happens in the transaction that stores the over's last ball, so it happens exactly once.
- An over cut short by the end of an innings is scored on the runs made. An over that never starts is void.
- Any over that has not started can be predicted; the app offers the next one.

## How the AI is stopped from inventing stats

**Ask the match.** The model never writes an answer. It gets the question and a list of lookups (`top_scorer`, `chase`, `over`...) and returns which to run. The server checks that against a schema, computes the result from stored balls and writes the sentence. A wrong model can pick the wrong lookup, but it cannot produce a number. It also cannot narrow a question to a team or innings the fan did not mention: testing on a real model showed it doing that, which gave true figures for the wrong question. Questions about the future, other matches or things not recorded are refused, some by a pattern in code before any model is asked. If no model is available, keyword rules choose the lookup.

**Commentary.** The model is told only about that ball, and never the score. Each line is then checked: every number in it (digits or words) must be one of that ball's runs, it cannot claim a wicket or boundary that did not happen, and it cannot name a player who was not involved. A line that fails is dropped and the first line stays.

**Innings summary.** The server gives the model numbered facts. Each highlight must say which fact it uses and may contain only that fact's names and numbers. If any fails, the facts themselves are shown.

**Chat moderation.** A word list blocks clear abuse with no model. The model judges the rest. If it does not answer in 3 seconds, the message goes through, having passed the word list: a stalled provider should not silence the chat.

## AI commentary and free quotas

The demo bowls about 34,500 balls a day. A free tier allows around 1,000 requests a day per model, so one request per ball is impossible. Instead:

- Every ball goes out at once with a line: one the AI wrote earlier for the same kind of ball (same result, shot, length and area, with names filled in), or a hand-written one.
- While someone is watching, balls are sent to the model in batches, at most every 12 seconds or at once for a wicket. The new line replaces the first and is saved for reuse. Kinds of ball that already have 3 lines are skipped, so requests fall over time.
- A daily limit on commentary keeps quota free for chat and Ask.
- A provider that is rate limited or failing is rested, and the next one is used. A slow model gets only part of the time limit, so the next still has a turn.
- Groq counts quota per model. Commentary and summaries use only the strongest model, so they cannot spend what chat and Ask need. Chat and Ask start with the fast model and may use the strong one as a backup.

Each ball stores its `commentarySource`: `ai`, `ai-reused` or `auto`. The app marks the first two.

## Data model

| Table | Key | Notes |
|---|---|---|
| `users` | `id` | Unique lower-case email, scrypt hash, `role` |
| `matches` | `id` | Teams, status, `game`, `seq`, current innings and over, lease owner and expiry |
| `balls` | `(match_id, seq)` | The full delivery as JSON, plus commentary and its source |
| `predictions` | unique `(match_id, game, innings, over_no, user_id)` | Bucket, status, runs, points |
| `chat_messages` | `id` | |
| `innings_summaries` | `(match_id, game, innings)` | |
| `commentary_lines` | `(signature, template)` | Reusable AI lines |
| `push_subscriptions` | `(endpoint, match_id)` | One row per device and match |
| `settings` | `key` | Push key pair |

`seq` rises forever within a match. `game` counts play-throughs of the looping demo. The scorecard is not stored: it is rebuilt from the balls, so it cannot drift from them.

## More than one instance

- **One bowler.** Each instance tries to bowl, but only the holder of the lease on the match row can save a ball. The lease lasts 6 seconds and is renewed by each ball. On shutdown it is released at once; after a crash another instance takes over when it expires, so the feed can pause for up to about 6 seconds.
- **Fan-out.** Redis pub/sub carries balls, chat and leaderboards to the other instances. Redis does not guarantee delivery, so an instance that sees a gap in `seq` reads the missing balls from Postgres.
- **Without Redis** a second instance reads new balls from Postgres every half second. This covers the overlap during a deploy, but chat is not shared.

## Security

| Risk | What stops it |
|---|---|
| Password guessing | 10 tries per account and address in 5 minutes, 150 per address. scrypt hashes; the same reply and timing for unknown emails |
| Flooding | Per address: 1,200 API calls a minute, 120 sign-ups in 5 minutes, 300 chat messages a minute, 60 questions a minute, 300 open sockets. Per fan: 5 chat messages in 10 seconds, 15 questions a minute |
| Faked addresses | `X-Forwarded-For` is believed only behind our proxy, which overwrites it. An IPv6 /64 counts as one address |
| Running up an AI bill | A daily limit on all AI requests. After it, the non-AI paths take over |
| Becoming admin | The role is never read from a request or a token, only from the database |
| SQL and script injection | Every query is parameterised; React escapes output; a strict Content Security Policy |
| Crashing the server | Input is checked at the edge, bodies are capped at 16 KB, slow requests are cut off, sockets that send messages or fall behind are closed |
| Abuse and spoofed names | Names go through the word list; control, direction-override and invisible characters are removed |
| Making the server call other hosts | Push subscriptions are accepted only for the browsers' own push services |
| A break-in through the app | The container runs without root, on a read-only disk, with no Linux capabilities and capped memory. Postgres has no open port and no route to the internet |

Not covered: a large distributed flood, which needs a service such as Cloudflare in front, and email verification, so accounts can be made with invented addresses.

## What breaks first at 100,000 fans

This is reasoning from the design, not a measurement: the load check here covers 50 fans.

1. **Sending, on one Node process.** one thread cannot do 100,000 sends inside a second for every ball. Fix: about 10 to 20 instances of the hub behind a load balancer, which the Redis path already allows.
2. **Everyone reconnecting at once** after a deploy or network blip. The replay comes from memory, so Postgres is not hit, and clients back off at random. Rolling restarts and a connection limit per instance are still needed.
3. **The leaderboard.** It is summed from all predictions after each over. It should move to a Redis sorted set, with only the top rows broadcast.
4. **Chat.** Sending every message to everyone grows with the square of the crowd. It needs rooms or sampling, and moderation would need a paid tier.
5. **First page load.** The app and the balls so far should come from a CDN with a one-second cache.

Postgres is not on this list: it takes one small write per ball however many fans watch.

## Trade-offs

- **Roles are read from the database on every request**, not from the token. It costs a query, and in return a role change takes effect at once.
- **Tokens are kept in `localStorage`**, as the contract asks for bearer tokens. A strict Content Security Policy limits the script-injection risk that brings.
- **Native WebSocket, not Socket.IO**, because the contract defines a plain JSON socket and replay by `seq` replaces what Socket.IO would add.
- **Embedded Postgres (PGlite) for local work**, so tests run the real SQL with nothing to install.
- **Viewers and rate limits** are shared through Redis when it is there, and per instance otherwise.
