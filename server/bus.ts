import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import type { ServerMessage } from "../shared/types";

export type BusMessage = ServerMessage | { type: "viewers"; count: number };
type Handler = (matchId: string, message: BusMessage, origin: string) => void;

const CHANNEL = "krikbuzz:events";

/** Carries events between instances. Without Redis it does nothing and the app runs as a single instance. */
export class Bus {
  readonly instanceId = randomUUID();
  readonly redis: Redis | null = null;
  private subscriber: Redis | null = null;

  constructor(url: string | null, private onRemote: Handler) {
    if (!url) return;
    const options = { maxRetriesPerRequest: 1, enableOfflineQueue: false };
    this.redis = new Redis(url, options);
    this.subscriber = new Redis(url, { ...options, enableOfflineQueue: true, maxRetriesPerRequest: null });
    for (const client of [this.redis, this.subscriber]) client.on("error", (err) => console.error("[redis]", err.message));
    this.subscriber.subscribe(CHANNEL).catch((err) => console.error("[redis] subscribe failed:", err.message));
    this.subscriber.on("message", (_channel, raw) => {
      const { origin, matchId, message } = JSON.parse(raw);
      if (origin !== this.instanceId) this.onRemote(matchId, message, origin);
    });
  }

  get connected() {
    return this.redis?.status === "ready" && this.subscriber?.status === "ready";
  }

  publish(matchId: string, message: BusMessage) {
    this.redis
      ?.publish(CHANNEL, JSON.stringify({ origin: this.instanceId, matchId, message }))
      .catch((err) => console.error("[redis] publish failed:", err.message));
  }

  async close() {
    this.redis?.disconnect();
    this.subscriber?.disconnect();
  }
}
