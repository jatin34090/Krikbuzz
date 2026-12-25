import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { Ball, ServerMessage } from "../shared/types";
import type { Bus } from "./bus";
import type { MatchStore } from "./matches";

interface Client {
  ws: WebSocket;
  /** Highest ball seq already sent on this socket. */
  cursor: number;
  alive: boolean;
}

/** A client this far behind is dropped. It reconnects with its last seq and loses nothing. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

export class Hub {
  private rooms = new Map<string, Set<Client>>();
  /** Viewer counts reported by the other instances. */
  private remoteViewers = new Map<string, Map<string, { count: number; at: number }>>();
  private lastPresence = new Map<string, number>();
  private wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private timers: NodeJS.Timeout[];

  constructor(server: Server, private store: MatchStore, private bus: Bus) {
    server.on("upgrade", (req, socket, head) => {
      if (new URL(req.url ?? "/", "http://x").pathname !== "/ws") return socket.destroy();
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.connect(ws, req).catch((err) => {
          console.error("[ws] connect failed:", err);
          ws.close(1011, "Try again");
        });
      });
    });
    this.timers = [
      setInterval(() => this.heartbeat(), 25_000),
      setInterval(() => this.announceViewers(), 2_000),
    ];
  }

  private async connect(ws: WebSocket, req: IncomingMessage) {
    ws.on("error", () => ws.terminate());
    const params = new URL(req.url!, "http://x").searchParams;
    const matchId = params.get("matchId") ?? "demo";
    const match = await this.store.get(matchId);
    if (!match) return ws.close(4404, "No such match");

    // From here to room.add there is no await. Node cannot run onBall in between,
    // so no ball can fall in the gap between the replay and the live stream.
    const since = params.get("since");
    const asked = since !== null && /^\d+$/.test(since) ? Number(since) : match.latestSeq;
    const client: Client = { ws, cursor: Math.min(asked, match.latestSeq), alive: true };
    this.send(client, JSON.stringify({ type: "hello", matchId, latestSeq: match.latestSeq } satisfies ServerMessage));
    for (const ball of match.ballsSince(client.cursor)) this.sendBall(client, ball.seq, encodeBall(ball));

    let room = this.rooms.get(matchId);
    if (!room) this.rooms.set(matchId, (room = new Set()));
    room.add(client);
    this.send(client, JSON.stringify({ type: "presence", viewers: this.viewers(matchId) } satisfies ServerMessage));
    ws.on("pong", () => (client.alive = true));
    ws.on("close", () => room.delete(client));
  }

  onBall(ball: Ball) {
    const data = encodeBall(ball);
    for (const client of this.rooms.get(ball.matchId) ?? []) this.sendBall(client, ball.seq, data);
  }

  broadcast(matchId: string, message: ServerMessage) {
    const data = JSON.stringify(message);
    for (const client of this.rooms.get(matchId) ?? []) this.send(client, data);
  }

  private sendBall(client: Client, seq: number, data: string) {
    if (seq <= client.cursor) return;
    client.cursor = seq;
    this.send(client, data);
  }

  private send(client: Client, data: string) {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) return client.ws.terminate();
    client.ws.send(data);
  }

  /** Fans watching on every instance. */
  viewers(matchId: string): number {
    let total = this.rooms.get(matchId)?.size ?? 0;
    for (const { count, at } of this.remoteViewers.get(matchId)?.values() ?? []) if (at > Date.now() - 10_000) total += count;
    return total;
  }

  setRemoteViewers(matchId: string, instance: string, count: number) {
    let counts = this.remoteViewers.get(matchId);
    if (!counts) this.remoteViewers.set(matchId, (counts = new Map()));
    counts.set(instance, { count, at: Date.now() });
  }

  private announceViewers() {
    for (const [matchId, room] of this.rooms) {
      this.bus.publish(matchId, { type: "viewers", count: room.size });
      const viewers = this.viewers(matchId);
      if (this.lastPresence.get(matchId) === viewers) continue;
      this.lastPresence.set(matchId, viewers);
      this.broadcast(matchId, { type: "presence", viewers });
    }
  }

  private heartbeat() {
    for (const room of this.rooms.values()) {
      for (const client of room) {
        if (!client.alive) client.ws.terminate();
        client.alive = false;
        client.ws.ping();
      }
    }
  }

  close() {
    this.timers.forEach(clearInterval);
    for (const ws of this.wss.clients) ws.close(1012, "Server restarting");
    this.wss.close();
  }
}

const encodeBall = (ball: Ball) => JSON.stringify({ type: "ball", ...ball });
