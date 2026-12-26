import { connect } from "node:net";
import type { IncomingMessage } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Llm } from "../server/ai/llm";
import { clientAddress } from "../server/security";
import { ADMIN, fakeLlm, launch, until } from "./helpers";

let app: Awaited<ReturnType<typeof launch>>;
beforeAll(async () => void (app = await launch({ behindProxy: true })));
afterAll(() => app.close());

const from = (address: string, path: string, init: RequestInit = {}) =>
  fetch(`http://localhost:${app.port}${path}`, { ...init, headers: { "content-type": "application/json", "x-forwarded-for": address, ...init.headers } });

describe("hostile requests", () => {
  it("survives malformed WebSocket addresses", async () => {
    for (const target of ["//", "http://", "/\\", "/ws?matchId=%00", "/ws?matchId=%E0&since=-1", "/wsx"]) {
      await new Promise<void>((resolve) => {
        const socket = connect(app.port, "localhost", () => socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
        socket.on("error", () => {});
        socket.on("close", () => resolve());
        setTimeout(() => socket.destroy(), 300);
      });
    }
    expect((await app.call("GET", "/api/health")).status).toBe(200);
  });

  it("answers odd input with a 4xx, never a 500", async () => {
    const { token } = await app.fan();
    expect((await app.call("GET", "/api/matches/a%00b")).status).toBe(404);
    expect((await app.call("GET", "/api/matches/%E0")).status).toBe(400);
    expect((await app.call("GET", "/api/matches/demo/leaderboard?game=99999999999")).status).toBe(400);
    expect((await app.call("POST", "/api/matches/a%00b/predictions", { innings: 1, over: 20, bucket: "0-5" }, token)).status).toBe(404);
    expect((await app.call("POST", "/api/matches/demo/chat", { text: "x".repeat(20_000) }, token)).status).toBe(413);
    expect((await app.call("POST", "/api/auth/login", { email: { $ne: null }, password: "x" })).status).toBe(400);
  });

  it("strips control, direction and invisible characters", async () => {
    const { token } = await app.fan();
    const { body } = await app.call("POST", "/api/matches/demo/chat", { text: "hi\u0000 \u202ethere\u200b 👨‍👩‍👧" }, token);
    expect(body.message.text).toBe("hi there 👨‍👩‍👧");
    expect((await app.call("POST", "/api/matches/demo/chat", { text: "\u200b\u202e" }, token)).status).toBe(400);
    expect((await app.call("POST", "/api/matches/demo/chat", { text: "fu\u200bck off" }, token)).status).toBe(422);
  });

  it("refuses an abusive display name", async () => {
    expect((await app.call("POST", "/api/auth/signup", { email: "rude@test.dev", password: "secret123", name: "fuck you" })).status).toBe(422);
  });

  it("closes a socket that floods the feed with messages", async () => {
    const watcher = app.watch("demo");
    await until(() => watcher.of("hello").length);
    for (let i = 0; i < 30; i++) (watcher as any).ws.send("x");
    await until(() => watcher.closed !== null);
    expect(watcher.closed).toBe(1008);
  });

  it("sends the protective headers", async () => {
    const res = await from("1.1.1.1", "/api/health", { headers: { "x-forwarded-proto": "https" } });
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(res.headers.get("strict-transport-security")).toBeTruthy();
    expect(res.headers.get("x-powered-by")).toBeNull();
  });
});

describe("limits", () => {
  it("stops password guessing without locking out the account's owner elsewhere", async () => {
    const guess = (address: string, password: string) => from(address, "/api/auth/login", { method: "POST", body: JSON.stringify({ email: ADMIN.email, password }) });
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await guess("9.9.9.9", `guess${i}`)).status);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
    expect((await guess("8.8.8.8", ADMIN.password)).status).toBe(200);
  });

  it("caps questions from one address", async () => {
    const codes = await Promise.all(Array.from({ length: 16 }, () => from("7.7.7.7", "/api/matches/demo/ask", { method: "POST", body: '{"question":"score"}' }).then((r) => r.status)));
    expect(codes.filter((c) => c === 429)).toHaveLength(1);
  });

  it("caps all API calls from one address", async () => {
    let refused = 0;
    for (let batch = 0; batch < 13; batch++) {
      const codes = await Promise.all(Array.from({ length: 100 }, () => from("6.6.6.6", "/api/auth/me").then((r) => r.status)));
      refused += codes.filter((c) => c === 429).length;
    }
    expect(refused).toBe(100);
    expect((await from("5.5.5.5", "/api/matches")).status).toBe(200);
  });

  it("stops calling the AI once the day's allowance is spent", async () => {
    const llm = await fakeLlm();
    const client = new Llm([llm.target], 2);
    for (let i = 0; i < 5; i++) await client.json({ system: "", user: "{}", maxTokens: 5, timeoutMs: 1000 });
    expect(llm.state.calls).toBe(2);
    llm.close();
  });
});

describe("client address", () => {
  const req = (forwarded?: string, remoteAddress = "::ffff:10.0.0.1") => ({ headers: forwarded ? { "x-forwarded-for": forwarded } : {}, socket: { remoteAddress } }) as unknown as IncomingMessage;
  it("cannot be faked by the client", () => {
    expect(clientAddress(req("1.2.3.4, 5.6.7.8"), true)).toBe("5.6.7.8");
    expect(clientAddress(req("1.2.3.4"), false)).toBe("10.0.0.1");
  });
  it("treats an IPv6 /64 as one client", () => {
    expect(clientAddress(req("2001:db8:1:2:aaaa::1"), true)).toBe(clientAddress(req("2001:db8:1:2:bbbb:1:2:3"), true));
    expect(clientAddress(req("2001:db8::1"), true)).toBe("2001:db8:0:0::/64");
  });
});
