import { applyBall, bucketFor, currentInnings, endsOver, newMatchState, type InningsState } from "../shared/cricket";
import { nextDelivery } from "../shared/simulator";
import { BUCKETS, type Ball, type CommentarySource } from "../shared/types";
import type { Bus } from "./bus";
import type { Config } from "./config";
import type { Db } from "./db";
import { HttpError } from "./http";
import type { LiveMatch, MatchStore } from "./matches";

export interface BallOutcome {
  match: LiveMatch;
  ball: Ball;
  /** Set when this ball ended an over. */
  over: { innings: number; over: number; runs: number; settled: number } | null;
  /** Set when this ball ended an innings. */
  inningsOver: InningsState | null;
}

interface Hooks {
  /** The line a ball goes out with. Must be instant: an AI line may replace it later. */
  firstLine(ball: Ball): { text: string; source: CommentarySource };
  /** A ball is saved and in memory: send it to this instance's fans. Must not wait for anything. */
  onBall(ball: Ball): void;
  /** Only on the instance that bowled the ball. Slow work (AI, push) starts here, after the ball has gone out. */
  onBowled(outcome: BallOutcome): void;
}

const LEASE_SECONDS = 6;

/**
 * Bowls the balls. Every instance runs this loop, but a ball is only saved by the holder of the
 * match's lease, so two instances never bowl the same match. If the holder dies, another takes over.
 */
export class Runner {
  private running = new Set<string>();
  private stopped = false;
  private scan: NodeJS.Timeout;

  constructor(private db: Db, private store: MatchStore, private bus: Bus, private config: Config, private hooks: Hooks) {
    this.scan = setInterval(() => this.startLive().catch((err) => console.error("[runner] scan failed:", err.message)), 5_000);
  }

  async startLive() {
    for (const { id } of await this.db.query<{ id: string }>("SELECT id FROM matches WHERE status = 'live'")) this.start(id);
  }

  /** Admin action. The demo is always live, so there it only reports that. */
  async simulate(matchId: string): Promise<{ matchId: string; status: "live"; started: boolean }> {
    const match = await this.store.get(matchId);
    if (!match) throw new HttpError(404, "no_match", "There is no match with that id.");
    const [started] = await this.db.query<{ game: number }>(
      `UPDATE matches SET game = CASE status WHEN 'completed' THEN game + 1 ELSE game END,
         status = 'live', cur_innings = 1, cur_over = 0
       WHERE id = $1 AND status <> 'live' RETURNING game`, [matchId],
    );
    if (started) match.row.status = "live";
    this.start(matchId);
    return { matchId, status: "live", started: Boolean(started) };
  }

  private start(matchId: string) {
    if (this.running.has(matchId) || this.stopped) return;
    this.running.add(matchId);
    this.loop(matchId)
      .catch((err) => console.error(`[runner] ${matchId} loop ended:`, err))
      .finally(() => this.running.delete(matchId));
  }

  private async loop(matchId: string) {
    let due = Date.now();
    while (!this.stopped) {
      let wait: number;
      try {
        const step = await this.step(matchId);
        if (step === "finished") return;
        // Without Redis, a follower learns about new balls by asking the database, so it must ask often.
        due = step === "bowled" ? Math.max(Date.now(), due + this.config.ballIntervalMs) : Date.now();
        wait = step === "bowled" ? due - Date.now() : Math.min(500, this.config.ballIntervalMs);
      } catch (err) {
        console.error(`[runner] ${matchId}:`, (err as Error).message);
        wait = 500;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  private async step(matchId: string): Promise<"bowled" | "followed" | "finished"> {
    const match = (await this.store.get(matchId))!;
    const [row] = await this.db.query<{ seq: number; game: number; status: string; may_bowl: boolean }>(
      "SELECT seq, game, status, (lease_owner = $2 OR lease_until < now()) AS may_bowl FROM matches WHERE id = $1",
      [matchId, this.bus.instanceId],
    );
    if (row.seq > match.latestSeq) await this.catchUp(match);
    if (row.status !== "live") return "finished";
    if (!row.may_bowl) return "followed";
    return (await this.bowl(match, row.game)) ? "bowled" : "followed";
  }

  /** Fetches balls another instance saved. Also repairs any gap left by a lost Redis message. */
  async catchUp(match: LiveMatch) {
    for (const ball of await this.store.ballsAfter(match.row.id, match.latestSeq)) {
      if (match.ingest(ball)) this.hooks.onBall(ball);
    }
  }

  async onRemoteBall(ball: Ball) {
    const match = await this.store.get(ball.matchId);
    if (!match || ball.seq <= match.latestSeq) return;
    if (ball.seq > match.latestSeq + 1) return this.catchUp(match);
    if (match.ingest(ball)) this.hooks.onBall(ball);
  }

  private async bowl(match: LiveMatch, game: number): Promise<boolean> {
    const { id, home, away, is_loop } = match.row;
    // Work on a copy: memory changes only once the ball is safely stored.
    const state = game === match.state.game ? structuredClone(match.state) : newMatchState(home, away, game);
    const ball = nextDelivery(state, id, match.latestSeq + 1);
    const line = this.hooks.firstLine(ball);
    ball.commentary = line.text;
    ball.commentarySource = line.source;
    const inn = currentInnings(state);
    applyBall(state, ball);

    const overRuns = inn.overRuns[ball.over - 1];
    const overEnded = endsOver(inn, ball);
    // Where the match stands after this ball. A new innings or game has not started an over yet.
    const next = state.done
      ? { game: is_loop ? game + 1 : game, innings: is_loop ? 1 : 2, over: is_loop ? 0 : ball.over }
      : inn.done ? { game, innings: 2, over: 0 } : { game, innings: ball.innings, over: ball.over };

    const settled = await this.db.tx(async (q) => {
      // Holding this row lock is what locks predictions: they read cur_over under a share lock.
      const claimed = await q.query(
        `UPDATE matches SET seq = $3, game = $4, cur_innings = $5, cur_over = $6, status = $7,
           lease_owner = $2, lease_until = now() + interval '${LEASE_SECONDS} seconds'
         WHERE id = $1 AND seq = $3 - 1 AND status = 'live' AND (lease_owner = $2 OR lease_until < now()) RETURNING id`,
        [id, this.bus.instanceId, ball.seq, next.game, next.innings, next.over, state.done && !is_loop ? "completed" : "live"],
      );
      if (!claimed.length) return null;
      const { commentary, commentarySource, ...data } = ball;
      await q.query(
        `INSERT INTO balls (match_id, seq, game, innings, over_no, data, commentary, commentary_source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, ball.seq, game, ball.innings, ball.over, JSON.stringify(data), commentary, commentarySource],
      );
      if (!overEnded) return 0;

      // Scored in the same transaction as the ball that ends the over: exactly once, even across a crash.
      const actual = BUCKETS.indexOf(bucketFor(overRuns));
      const scored = await q.query(
        `UPDATE predictions SET status = 'scored', runs = $5,
           points = CASE abs(bucket - $6) WHEN 0 THEN 10 WHEN 1 THEN 3 ELSE 0 END
         WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 AND status = 'pending' RETURNING id`,
        [id, game, ball.innings, ball.over, overRuns, actual],
      );
      if (inn.done) {
        await q.query("UPDATE predictions SET status = 'void' WHERE match_id = $1 AND game = $2 AND innings = $3 AND status = 'pending'", [id, game, ball.innings]);
      }
      if (state.done && is_loop) await q.query("DELETE FROM balls WHERE match_id = $1 AND game <= $2", [id, next.game - this.config.keepGames]);
      return scored.length;
    });
    if (settled === null) return false;

    match.ingest(ball);
    this.hooks.onBall(ball);
    this.bus.publish(id, { type: "ball", ...ball });
    this.hooks.onBowled({
      match, ball,
      over: overEnded ? { innings: ball.innings, over: ball.over, runs: overRuns, settled } : null,
      inningsOver: inn.done ? inn : null,
    });
    return true;
  }

  async close() {
    this.stopped = true;
    clearInterval(this.scan);
    // Hand over at once instead of making the next instance wait for the lease to run out.
    await this.db.query("UPDATE matches SET lease_until = '-infinity' WHERE lease_owner = $1", [this.bus.instanceId]).catch(() => {});
  }
}
