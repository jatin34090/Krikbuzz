import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { Ball, ServerMessage } from "../shared/types";
import type { Bus } from "./bus";
import type { MatchStore } from "./matches";
import type { RateLimiter } from "./ratelimit";
import { clientAddress } from "./security";

interface Client {
  ws: WebSocket;
  /** Highest ball seq already sent on this socket. */
  cursor: number;
  alive: boolean;
}

/** A client this far behind is dropped. It reconnects with its last seq and loses nothing. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
/** Roomy, because an office, a campus or a mobile network can share one address. */
const MAX_SOCKETS_PER_ADDRESS = 300;
const MAX_NEW_SOCKETS_PER_MINUTE = 600;
const MAX_SOCKETS = 10_000;

export class Hub {
  private rooms = new Map<string, Set<Client>>();
  /** Viewer counts reported by the other instances. */
  private remoteViewers = new Map<string, Map<string, { count: number; at: number }>>();
  private lastPresence = new Map<string, number>();
  private wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private timers: NodeJS.Timeout[];
  private perAddress = new Map<string, number>();

  constructor(server: Server, private store: MatchStore, private bus: Bus, private limiter: RateLimiter, private behindProxy: boolean) {
    server.on("upgrade", (req, socket, head) => {
      // This runs outside any request handler: an error thrown here would take the whole server down.
      socket.on("error", () => socket.destroy());
      if (!/^\/ws(\?|$)/.test(req.url ?? "")) return socket.destroy();
      void this.admit(req).then((refusal) => {
        if (refusal) return socket.end(`HTTP/1.1 ${refusal}\r\nConnection: close\r\n\r\n`);
        this.accept(req, socket, head);
      }, () => socket.destroy());
    });
    this.timers = [
      setInterval(() => this.heartbeat(), 25_000),
      setInterval(() => this.announceViewers(), 2_000),
    ];
  }

  private async admit(req: IncomingMessage): Promise<string | null> {
    const address = clientAddress(req, this.behindProxy);
    if (this.wss.clients.size >= MAX_SOCKETS) return "503 Service Unavailable";
    if ((this.perAddress.get(address) ?? 0) >= MAX_SOCKETS_PER_ADDRESS) return "429 Too Many Requests";
    if (await this.limiter.take(`ws:${address}`, MAX_NEW_SOCKETS_PER_MINUTE, 60_000)) return "429 Too Many Requests";
    return null;
  }

  private accept(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const address = clientAddress(req, this.behindProxy);
    this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.perAddress.set(address, (this.perAddress.get(address) ?? 0) + 1);
        ws.on("close", () => {
          const left = this.perAddress.get(address)! - 1;
          if (left) this.perAddress.set(address, left);
          else this.perAddress.delete(address);
        });
        // The feed is one-way. Anyone sending a stream of messages is not our client.
        let received = 0;
        ws.on("message", () => ++received > 20 && ws.close(1008, "This feed takes no messages"));
        this.connect(ws, req).catch((err) => {
          console.error("[ws] connect failed:", err);
          ws.close(1011, "Try again");
        });
    });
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
