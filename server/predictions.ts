import { z } from "zod";
import { OVERS } from "../shared/cricket";
import { BUCKETS, type LeaderboardRow, type Prediction } from "../shared/types";
import type { Db } from "./db";
import { HttpError } from "./http";

export const predictionBody = z.object({
  innings: z.number().int().min(1, "innings must be 1 or 2").max(2, "innings must be 1 or 2"),
  over: z.number().int().min(1, `over must be between 1 and ${OVERS}`).max(OVERS, `over must be between 1 and ${OVERS}`),
  bucket: z.enum(BUCKETS, `bucket must be one of ${BUCKETS.join(", ")}`),
});

export class Predictions {
  constructor(private db: Db) {}

  async create(matchId: string, userId: string, input: z.infer<typeof predictionBody>): Promise<Prediction> {
    return this.db.tx(async (q) => {
      // The share lock makes this and the first ball of the over happen one after the other, never together.
      const [match] = await q.query<{ game: number; status: string; cur_innings: number; cur_over: number }>(
        "SELECT game, status, cur_innings, cur_over FROM matches WHERE id = $1 FOR SHARE", [matchId],
      );
      if (!match) throw new HttpError(404, "no_match", "There is no match with that id.");
      if (match.status === "completed") throw new HttpError(409, "match_over", "This match has finished.");
      const started = input.innings < match.cur_innings || (input.innings === match.cur_innings && input.over <= match.cur_over);
      if (started) throw new HttpError(409, "over_locked", `Over ${input.over} has already started, so predictions for it are locked.`);

      const saved = await q.query(
        `INSERT INTO predictions (match_id, game, innings, over_no, user_id, bucket) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (match_id, game, innings, over_no, user_id) DO NOTHING RETURNING id`,
        [matchId, match.game, input.innings, input.over, userId, BUCKETS.indexOf(input.bucket)],
      );
      if (!saved.length) throw new HttpError(409, "already_predicted", `You have already predicted over ${input.over}.`);
      return { game: match.game, ...input, status: "pending", runs: null, points: 0 };
    });
  }

  async mine(matchId: string, userId: string): Promise<Prediction[]> {
    const rows = await this.db.query(
      `SELECT game, innings, over_no, bucket, status, runs, points FROM predictions
       WHERE match_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 50`, [matchId, userId],
    );
    return rows.map((r) => ({ game: r.game, innings: r.innings, over: r.over_no, bucket: BUCKETS[r.bucket], status: r.status, runs: r.runs, points: r.points }));
  }

  /** Totals for the match across every play-through, or for one game when given. */
  async leaderboard(matchId: string, game: number | null = null): Promise<LeaderboardRow[]> {
    return this.db.query<LeaderboardRow>(
      `SELECT rank() OVER (ORDER BY sum(p.points) DESC)::int AS rank, u.id AS "userId", u.name,
         sum(p.points)::int AS points,
         (count(*) FILTER (WHERE p.points = 10))::int AS correct,
         (count(*) FILTER (WHERE p.status = 'scored'))::int AS predictions
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1 AND p.status <> 'void' AND ($2::int IS NULL OR p.game = $2)
       GROUP BY u.id, u.name ORDER BY points DESC, correct DESC, min(p.id) LIMIT 100`, [matchId, game],
    );
  }
}
