import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb } from "../server/db";
import { launch } from "./helpers";

let app: Awaited<ReturnType<typeof launch>>;
// Slow balls, so that no wicket falls and nothing is sent to the made-up device during the test.
beforeAll(async () => void (app = await launch({ ballIntervalMs: 60_000 })));
afterAll(() => app.close());

const device = (id: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, keys: { p256dh: "x", auth: "y" } });

describe("wicket alerts", () => {
  const matches = async (token: string, id: string) => (await app.call("POST", "/api/push/status", { endpoint: device(id).endpoint }, token)).body.matches;

  it("are turned on and off for each match separately", async () => {
    const { token } = await app.fan();
    for (const match of ["demo", "derby", "demo"]) expect((await app.call("POST", `/api/matches/${match}/push`, device("a"), token)).status).toBe(204);
    expect(await matches(token, "a")).toEqual(["demo", "derby"]);
    const off = await app.call("DELETE", "/api/push", { endpoint: device("a").endpoint, matchId: "demo" }, token);
    expect(off.body).toEqual({ matches: ["derby"] });
    await app.call("DELETE", "/api/push", { endpoint: device("a").endpoint }, token);
    expect(await matches(token, "a")).toEqual([]);
  });

  it("belong to the fan who used the device last, and are private to them", async () => {
    const [first, second] = [await app.fan(), await app.fan()];
    await app.call("POST", "/api/matches/demo/push", device("b"), first.token);
    expect(await matches(second.token, "b")).toEqual([]);
    await app.call("DELETE", "/api/push", { endpoint: device("b").endpoint }, second.token);
    expect(await matches(first.token, "b")).toEqual(["demo"]);
    await app.call("POST", "/api/matches/derby/push", device("b"), second.token);
    expect(await matches(first.token, "b")).toEqual([]);
    expect((await app.call("POST", "/api/push/status", { endpoint: "x" })).status).toBe(401);
  });

  it("keeps existing alerts when an older database is upgraded", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "krikbuzz-push-"));
    const config = { databaseUrl: null, embeddedDbDir: dir };
    let db = await openDb(config);
    await db.query("ALTER TABLE push_subscriptions DROP CONSTRAINT push_subscriptions_pkey, ADD PRIMARY KEY (endpoint)");
    const [{ id }] = await db.query("INSERT INTO users (email, password_hash, name) VALUES ('old@test.dev', 'x', 'Old') RETURNING id");
    const add = (match: string) => db.query("INSERT INTO push_subscriptions (endpoint, match_id, user_id, subscription) VALUES ('e', $1, $2, '{}')", [match, id]);
    await add("demo");
    await expect(add("derby")).rejects.toThrow();
    await db.close();
    // Twice: the upgrade must also be safe to run on every later start.
    for (let i = 0; i < 2; i++) {
      db = await openDb(config);
      if (i === 0) await add("derby");
      expect(await db.query("SELECT match_id FROM push_subscriptions ORDER BY match_id")).toEqual([{ match_id: "demo" }, { match_id: "derby" }]);
      await db.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });
});
