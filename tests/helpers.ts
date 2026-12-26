import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import type { Ball, ServerMessage } from "../shared/types";
import { startApp } from "../server/app";
import { loadConfig, type Config, type LlmTarget } from "../server/config";

export const ADMIN = { email: "admin@test.dev", password: "admin-pass-1" };

export async function launch(overrides: Partial<Config> = {}) {
  const app = await startApp({
    ...loadConfig({}),
    port: 0,
    embeddedDbDir: null,
    ballIntervalMs: 40,
    commentaryGapMs: 50,
    seedUsers: [{ ...ADMIN, name: "Admin", role: "admin" }],
    ...overrides,
  });
  const base = `http://localhost:${app.port}`;
  let n = 0;
  return {
    ...app,
    async call(method: string, path: string, body?: unknown, token?: string) {
      const res = await fetch(base + path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      });
      return {
        status: res.status,
        body: (await res.json().catch(() => null)) as any,
      };
    },
    async fan(name = "Fan") {
      const { body } = await this.call("POST", "/api/auth/signup", {
        email: `fan${++n}-${app.port}@test.dev`,
        password: "secret123",
        name,
      });
      return body as { token: string; user: { id: string; role: string } };
    },
    watch: (matchId: string, since?: number) =>
      new Watcher(
        `ws://localhost:${app.port}/ws?matchId=${matchId}${since === undefined ? "" : `&since=${since}`}`,
      ),
  };
}

export class Watcher {
  messages: ServerMessage[] = [];
  receivedAt = new Map<number, number>();
  closed: number | null = null;
  private ws: WebSocket;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on("message", (raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === "ball") this.receivedAt.set(message.seq, Date.now());
      this.messages.push(message);
    });
    this.ws.on("close", (code) => (this.closed = code));
    this.ws.on("error", () => {});
  }
  of<T extends ServerMessage["type"]>(type: T) {
    return this.messages.filter((m) => m.type === type) as Extract<
      ServerMessage,
      { type: T }
    >[];
  }
  get seqs() {
    return this.of("ball").map((b: Ball) => b.seq);
  }
  close() {
    this.ws.close();
  }
}

export async function until<T>(
  check: () => T | Promise<T>,
  ms = 15_000,
): Promise<Exclude<T, false | null | undefined>> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value as Exclude<T, false | null | undefined>;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${check}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

export const isUnbroken = (seqs: number[]) =>
  seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1);

/** Stands in for an LLM provider, so tests can make it lie, stall or fail. */
export async function fakeLlm() {
  const state = {
    calls: 0,
    respond: (_system: string, _user: any): unknown => ({}),
    status: 200,
    delayMs: 0,
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    state.calls += 1;
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    const { messages } = JSON.parse(raw);
    res.writeHead(state.status, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify(
                state.respond(
                  messages[0].content,
                  JSON.parse(messages[1].content),
                ),
              ),
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, r));
  const target: LlmTarget = {
    provider: "fake",
    model: "fake",
    apiKey: "x",
    baseUrl: `http://localhost:${(server.address() as AddressInfo).port}`,
  };
  return {
    state,
    target,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
