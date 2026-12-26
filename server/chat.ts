import { z } from "zod";
import type { ChatMessage } from "../shared/types";
import type { Moderation } from "./ai/moderation";
import type { User } from "./auth";
import type { Db } from "./db";
import { HttpError } from "./http";
import type { RateLimiter } from "./ratelimit";
import { userText } from "./security";

export const chatBody = z.object({
  text: userText.pipe(z.string().min(1, "Write a message first").max(280, "Keep messages under 280 characters")),
});

export class Chat {
  constructor(private db: Db, private limiter: RateLimiter, private moderation: Moderation) {}

  async post(matchId: string, user: User, text: string): Promise<ChatMessage> {
    // Limit first: a flood should not be able to spend the moderation quota.
    const wait = await this.limiter.take(`chat:${user.id}`, 5, 10_000);
    if (wait) throw new HttpError(429, "slow_down", `You can send 5 messages every 10 seconds. Try again in ${wait}s.`, wait);
    if (!(await this.moderation.allows(text))) {
      throw new HttpError(422, "blocked", "That message was blocked because it reads as abusive. Reword it and try again.");
    }
    const [row] = await this.db.query(
      "INSERT INTO chat_messages (match_id, user_id, body) VALUES ($1, $2, $3) RETURNING id, created_at", [matchId, user.id, text],
    );
    return { id: Number(row.id), userId: user.id, name: user.name, text, at: new Date(row.created_at).toISOString() };
  }

  async recent(matchId: string): Promise<ChatMessage[]> {
    const rows = await this.db.query(
      `SELECT c.id, c.user_id, u.name, c.body, c.created_at FROM chat_messages c JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 50`, [matchId],
    );
    return rows.reverse().map((r) => ({ id: Number(r.id), userId: r.user_id, name: r.name, text: r.body, at: new Date(r.created_at).toISOString() }));
  }
}
