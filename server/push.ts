import * as webpush from "web-push";
import { z } from "zod";
import { describeWicket } from "../shared/cricket";
import type { Ball } from "../shared/types";
import type { Db } from "./db";
import { MATCH_ID } from "./security";

// The server sends requests to this address, so only the browsers' own push services are accepted.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

export const subscriptionBody = z.object({
  endpoint: z.url().max(1000).refine((url) => {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" && PUSH_HOSTS.test(hostname);
  }, "This browser's push service is not supported"),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
});
export const deviceBody = z.object({ endpoint: z.string().max(1000) });
/** Without a match, alerts stop for every match on this device. */
export const unsubscribeBody = deviceBody.extend({ matchId: z.string().regex(MATCH_ID).optional() });

export class Push {
  publicKey = "";

  constructor(private db: Db, private subject: string) {}

  /** The key pair is made once and kept in the database, so subscriptions survive a redeploy. */
  async load() {
    await this.db.query("INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING", [JSON.stringify(webpush.generateVAPIDKeys())]);
    const [{ value }] = await this.db.query("SELECT value FROM settings WHERE key = 'vapid'");
    webpush.setVapidDetails(this.subject, value.publicKey, value.privateKey);
    this.publicKey = value.publicKey;
  }

  async subscribe(matchId: string, userId: string, subscription: z.infer<typeof subscriptionBody>) {
    await this.db.tx(async (q) => {
      // A device belongs to whoever used it last: the previous fan's alerts stop.
      await q.query("DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id <> $2", [subscription.endpoint, userId]);
      await q.query(
        `INSERT INTO push_subscriptions (endpoint, match_id, user_id, subscription) VALUES ($1,$2,$3,$4)
         ON CONFLICT (endpoint, match_id) DO UPDATE SET user_id = excluded.user_id, subscription = excluded.subscription`,
        [subscription.endpoint, matchId, userId, JSON.stringify(subscription)],
      );
    });
  }

  /** The matches this device gets alerts for. */
  async matches(userId: string, endpoint: string): Promise<string[]> {
    const rows = await this.db.query("SELECT match_id FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2 ORDER BY match_id", [endpoint, userId]);
    return rows.map((r) => r.match_id);
  }

  async unsubscribe(userId: string, endpoint: string, matchId?: string) {
    await this.db.query("DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2 AND ($3::text IS NULL OR match_id = $3)", [endpoint, userId, matchId ?? null]);
  }

  async wicket(ball: Ball) {
    const subscriptions = await this.db.query("SELECT endpoint, subscription FROM push_subscriptions WHERE match_id = $1", [ball.matchId]);
    const payload = JSON.stringify({
      title: `Wicket! ${ball.batting} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs})`,
      body: `${ball.wicket!.out} ${describeWicket(ball)}`,
      matchId: ball.matchId,
    });
    await Promise.all(subscriptions.map(async ({ endpoint, subscription }) => {
      try {
        await webpush.sendNotification(subscription, payload, { TTL: 60, urgency: "high", timeout: 5000 });
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // The browser has dropped this subscription for good.
        if (status === 404 || status === 410) await this.db.query("DELETE FROM push_subscriptions WHERE endpoint = $1", [endpoint]);
      }
    }));
  }
}
