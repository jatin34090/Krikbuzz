import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { bucketFor, nextOver } from "../shared/cricket";
import type { InningsSummary, ServerMessage } from "../shared/types";
import { Ask, askBody } from "./ai/ask";
import { Commentary } from "./ai/commentary";
import { Llm } from "./ai/llm";
import { Moderation } from "./ai/moderation";
import { summarise } from "./ai/summary";
import { Auth, loginBody, signupBody } from "./auth";
import { Bus } from "./bus";
import { Chat, chatBody } from "./chat";
import type { Config } from "./config";
import { openDb } from "./db";
import { HttpError } from "./http";
import { Hub } from "./hub";
import { type LiveMatch, MatchStore } from "./matches";
import { predictionBody, Predictions } from "./predictions";
import { deviceBody, Push, subscriptionBody, unsubscribeBody } from "./push";
import { RateLimiter } from "./ratelimit";
import { type BallOutcome, Runner } from "./runner";
import { clientAddress } from "./security";

const logError = (what: string) => (err: Error) => console.error(`[${what}]`, err.message);

export async function startApp(config: Config) {
  const db = await openDb(config);
  const app = express();
  const server = createServer(app);

  const store = new MatchStore(db, config.keepGames);
  const bus = new Bus(config.redisUrl, (matchId, message, origin) => {
    if (message.type === "viewers") return hub.setRemoteViewers(matchId, origin, message.count);
    if (message.type === "ball") return void runner.onRemoteBall(message).catch(logError("remote ball"));
    if (message.type === "commentary") {
      void store.get(matchId).then((m) => {
        const ball = m?.find(message.ballSeq);
        if (ball) Object.assign(ball, { commentary: message.text, commentarySource: message.source });
      }).catch(logError("remote commentary"));
    }
    hub.broadcast(matchId, message);
  });
  const limiter = new RateLimiter(bus.redis);
  const hub = new Hub(server, store, bus, limiter, config.behindProxy);
  // Drop clients that open a request and then trickle it in to hold the connection.
  server.headersTimeout = 10_000;
  server.requestTimeout = 20_000;
  const auth = new Auth(db, config);
  const llm = new Llm(config.llm, config.llmDailyRequests);
  const predictions = new Predictions(db);
  const chat = new Chat(db, limiter, new Moderation(llm));
  const ask = new Ask(llm);
  const push = new Push(db, config.vapidSubject);

  /** Sends a non-ball event to every fan of the match on every instance. */
  const announce = (matchId: string, message: ServerMessage) => {
    hub.broadcast(matchId, message);
    bus.publish(matchId, message);
  };

  // Live AI lines are only worth their quota while someone can see them.
  const lastRead = new Map<string, number>();
  const commentary = new Commentary(db, llm, {
    dailyRequests: config.commentaryDailyRequests,
    gapMs: config.commentaryGapMs,
    isWatched: (id) => hub.viewers(id) > 0 || (lastRead.get(id) ?? 0) > Date.now() - 60_000,
    onLine: (ball) => announce(ball.matchId, { type: "commentary", ballSeq: ball.seq, text: ball.commentary, source: ball.commentarySource }),
  });

  async function saveSummary({ match, inningsOver }: BallOutcome) {
    const summary = await summarise(llm, match.state.game, inningsOver!);
    await db.query(
      `INSERT INTO innings_summaries (match_id, game, innings, headline, highlights, source) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [match.row.id, summary.game, summary.innings, summary.headline, JSON.stringify(summary.highlights), summary.source],
    );
    announce(match.row.id, { type: "summary", ...summary });
  }

  const runner = new Runner(db, store, bus, config, {
    firstLine: commentary.firstLine,
    onBall: (ball) => hub.onBall(ball),
    onBowled(outcome) {
      const { match, ball, over } = outcome;
      const id = match.row.id;
      commentary.enqueue(ball, match.row.home, match.row.away);
      if (ball.wicket) push.wicket(ball).catch(logError("push"));
      if (outcome.inningsOver) saveSummary(outcome).catch(logError("summary"));
      if (over?.settled) {
        const settled = { game: ball.game, innings: over.innings, over: over.over, runs: over.runs, bucket: bucketFor(over.runs) };
        predictions.leaderboard(id)
          .then((leaderboard) => announce(id, { type: "leaderboard", leaderboard, settled }))
          .catch(logError("leaderboard"));
      }
    },
  });

  // ---- HTTP ----
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Permissions-Policy": "microphone=(self), camera=(), geolocation=(), payment=()",
      "Content-Security-Policy": "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    });
    if (config.behindProxy && req.headers["x-forwarded-proto"] === "https") res.set("Strict-Transport-Security", "max-age=31536000");
    next();
  });

  const api = express.Router();
  api.use((req, res, next) => {
    // Auth is a bearer header, never a cookie, so other origins gain nothing they could not do directly.
    res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type", "Cache-Control": "no-store" });
    if (req.method === "OPTIONS") return void res.sendStatus(204);
    next();
  });
  api.use(express.json({ limit: "16kb" }));
  api.get("/health", (_req, res) => void res.json({ status: "ok" }));

  const addressOf = (req: Request) => clientAddress(req, config.behindProxy);
  const limit = async (key: string, max: number, windowMs: number, message: string) => {
    const wait = await limiter.take(key, max, windowMs);
    if (wait) throw new HttpError(429, "slow_down", `${message} Try again in ${wait}s.`, wait);
  };
  // A ceiling for one address across the whole API, checked before anything touches the database.
  api.use(async (req, _res, next) => {
    await limit(`api:${addressOf(req)}`, 1200, 60_000, "Too many requests from this network.");
    next();
  });
  api.use(auth.identify);
  const findMatch = async (req: Request): Promise<LiveMatch> => {
    const id = String(req.params.id);
    const match = await store.get(id);
    if (!match) throw new HttpError(404, "no_match", "There is no match with that id.");
    lastRead.set(id, Date.now());
    return match;
  };

  api.post("/auth/signup", async (req, res) => {
    const input = signupBody.parse(req.body);
    // Roomy, because a whole stadium or office can share one address.
    await limit(`signup:${addressOf(req)}`, 120, 300_000, "Too many new accounts from this network.");
    res.status(201).json(await auth.signup(input));
  });
  api.post("/auth/login", async (req, res) => {
    const input = loginBody.parse(req.body);
    // Per account, against guessing one password; per address, against trying a stolen list.
    await limit(`login:${addressOf(req)}:${input.email}`, 10, 300_000, "Too many login attempts.");
    await limit(`login:${addressOf(req)}`, 150, 300_000, "Too many login attempts from this network.");
    res.json(await auth.login(input));
  });
  api.get("/auth/me", auth.requireUser, (req, res) => void res.json({ user: req.user }));

  const overview = (match: LiveMatch) => ({
    ...match.info,
    innings: match.state.innings.map((i) => ({ innings: i.innings, batting: i.batting.code, runs: i.runs, wickets: i.wickets, legal: i.legal, target: i.target })),
    result: match.state.result,
    nextOver: nextOver(match.state),
  });
  api.get("/matches", async (_req, res) => void res.json({ matches: (await store.list()).map(overview) }));
  api.get("/matches/:id", async (req, res) => {
    const match = await findMatch(req);
    const summaries = await db.query<InningsSummary>(
      "SELECT game, innings, headline, highlights, source FROM innings_summaries WHERE match_id = $1 AND game = $2 ORDER BY innings", [match.row.id, match.state.game],
    );
    // startSeq is the seq just before this game's first ball: read balls since it to rebuild the scorecard.
    res.json({ match: { ...overview(match), startSeq: (match.currentGameBalls()[0]?.seq ?? match.latestSeq + 1) - 1, summaries } });
  });
  api.get("/matches/:id/balls", async (req, res) => {
    const { since } = z.object({ since: z.coerce.number().int().min(0, "since must be 0 or more").default(0) }).parse(req.query);
    const match = await findMatch(req);
    res.json({ balls: match.ballsSince(since), latestSeq: match.latestSeq });
  });
  api.post("/matches/:id/simulate", auth.requireAdmin, async (req, res) => {
    await limit(`simulate:${req.user!.id}`, 10, 60_000, "Too many simulation requests.");
    res.status(202).json(await runner.simulate((await findMatch(req)).row.id));
  });

  api.post("/matches/:id/predictions", auth.requireUser, async (req, res) => {
    const body = predictionBody.parse(req.body);
    const prediction = await predictions.create((await findMatch(req)).row.id, req.user!.id, body);
    res.status(201).json({ prediction });
  });
  api.get("/matches/:id/predictions", auth.requireUser, async (req, res) =>
    void res.json({ predictions: await predictions.mine((await findMatch(req)).row.id, req.user!.id) }));
  api.get("/matches/:id/leaderboard", async (req, res) => {
    const { game } = z.object({ game: z.coerce.number().int().min(1).max(1e9).optional() }).parse(req.query);
    res.json({ leaderboard: await predictions.leaderboard((await findMatch(req)).row.id, game) });
  });

  api.get("/matches/:id/chat", async (req, res) => void res.json({ messages: await chat.recent((await findMatch(req)).row.id) }));
  api.post("/matches/:id/chat", auth.requireUser, async (req, res) => {
    const { text } = chatBody.parse(req.body);
    const match = await findMatch(req);
    // The 5 in 10 seconds is per fan; this stops one person getting round it with many accounts.
    await limit(`chat-address:${addressOf(req)}`, 300, 60_000, "Too many messages from this network.");
    const message = await chat.post(match.row.id, req.user!, text);
    announce(match.row.id, { type: "chat", message });
    res.status(201).json({ message });
  });
  api.post("/matches/:id/ask", async (req, res) => {
    const { question } = askBody.parse(req.body);
    const match = await findMatch(req);
    await limit(`ask:${req.user?.id ?? addressOf(req)}`, 15, 60_000, "That's a lot of questions.");
    await limit(`ask-address:${addressOf(req)}`, 60, 60_000, "That's a lot of questions from this network.");
    res.json(await ask.answer(match, question));
  });

  api.get("/push/key", (_req, res) => void res.json({ publicKey: push.publicKey }));
  api.post("/matches/:id/push", auth.requireUser, async (req, res) => {
    const subscription = subscriptionBody.parse(req.body);
    await push.subscribe((await findMatch(req)).row.id, req.user!.id, subscription);
    res.sendStatus(204);
  });
  api.delete("/push", auth.requireUser, async (req, res) => {
    const { endpoint, matchId } = unsubscribeBody.parse(req.body);
    await push.unsubscribe(req.user!.id, endpoint, matchId);
    res.json({ matches: await push.matches(req.user!.id, endpoint) });
  });
  // A POST because the endpoint is private to the device, and addresses end up in logs.
  api.post("/push/status", auth.requireUser, async (req, res) =>
    void res.json({ matches: await push.matches(req.user!.id, deviceBody.parse(req.body).endpoint) }));
  api.use(() => {
    throw new HttpError(404, "not_found", "There is nothing at this address.");
  });
  app.use("/api", api);

  const web = path.resolve("dist/web");
  if (existsSync(web)) {
    app.use("/assets", express.static(path.join(web, "assets"), { immutable: true, maxAge: "1y", fallthrough: false }));
    app.use(express.static(web, { maxAge: 0 }));
    app.get(/.*/, (_req, res) => res.sendFile(path.join(web, "index.html")));
  }

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return void res.end();
    if (err instanceof HttpError) {
      if (err.retryAfter) res.set("Retry-After", String(err.retryAfter));
      return void res.status(err.status).json({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof z.ZodError) return void res.status(400).json({ error: { code: "invalid", message: err.issues[0].message } });
    // Body parser and static file errors carry their own 4xx status.
    if (err?.status >= 400 && err.status < 500) return void res.status(err.status).json({ error: { code: "bad_request", message: "That request could not be read." } });
    console.error("[http]", err);
    res.status(500).json({ error: { code: "server_error", message: "Something went wrong on our side. Try again." } });
  });

  // Old chat is deleted so that the disk cannot be filled over time.
  const pruneChat = () => db.query("DELETE FROM chat_messages WHERE created_at < now() - interval '30 days'").catch(logError("prune"));
  const pruneTimer = setInterval(pruneChat, 6 * 3_600_000);
  await pruneChat();
  await auth.seed();
  await push.load();
  await commentary.load();
  await store.get("demo");
  await new Promise<void>((resolve) => server.listen(config.port, resolve));
  await runner.startLive();

  return {
    port: (server.address() as AddressInfo).port,
    db,
    instanceId: bus.instanceId,
    async close() {
      clearInterval(pruneTimer);
      await runner.close();
      commentary.close();
      hub.close();
      limiter.close();
      await bus.close();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await db.close();
    },
  };
}
