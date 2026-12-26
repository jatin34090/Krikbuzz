import pg from "pg";
import { describe, expect, it } from "vitest";
import { isUnbroken, launch, until } from "./helpers";

// Needs real servers: docker compose up -d, then npm run test:scale. The addresses come from .env.
const serverUrl = process.env.TEST_DATABASE_URL ?? "";
// A database of its own, so the tests never touch local data.
const databaseUrl = serverUrl.replace(/\/[^/]*$/, "/krikbuzz_scale_test");
const redisUrl = process.env.TEST_REDIS_URL ?? "";

async function reset() {
  const client = new pg.Client(serverUrl);
  await client.connect();
  await client.query("DROP DATABASE IF EXISTS krikbuzz_scale_test WITH (FORCE)");
  await client.query("CREATE DATABASE krikbuzz_scale_test");
  await client.end();
}

describe.skipIf(!process.env.SCALE_TEST || !serverUrl || !redisUrl)("two instances", () => {
  it("bowl one match between them, share chat and limits, and survive losing the leader", async () => {
    await reset();
    const options = { databaseUrl, redisUrl, ballIntervalMs: 100, jwtSecret: "shared-secret-for-both-instances" };
    const [a, b] = await Promise.all([launch(options), launch(options)]);
    const onA = a.watch("demo", 0);
    const onB = b.watch("demo", 0);
    await until(() => onA.seqs.length > 30 && onB.seqs.length > 30);
    for (const fan of [onA, onB]) {
      expect(isUnbroken(fan.seqs)).toBe(true);
      const live = fan.of("ball").slice(10);
      expect(Math.max(...live.map((x) => fan.receivedAt.get(x.seq)! - Date.parse(x.at)))).toBeLessThan(1000);
    }
    // Same ball, same content, wherever a fan is connected.
    const strip = (w: typeof onA) => w.of("ball").slice(0, 30).map(({ seq, runs, striker, at }) => ({ seq, runs, striker, at }));
    expect(strip(onA)).toEqual(strip(onB));

    const { token } = await a.fan("Zoya");
    const say = (app: typeof a, n: number) => app.call("POST", "/api/matches/demo/chat", { text: `message ${n}` }, token);
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await say(i % 2 ? a : b, i)).status);
    expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
    await until(() => onA.of("chat").length === 5 && onB.of("chat").length === 5);
    await until(() => onA.of("presence").at(-1)?.viewers === 2, 8000);

    const [{ lease_owner }] = await a.db.query("SELECT lease_owner FROM matches WHERE id = 'demo'");
    const aLeads = lease_owner === a.instanceId;
    const [leader, survivor, fan] = aLeads ? [a, b, onB] : [b, a, onA];
    await leader.close();
    const seen = fan.seqs.length;
    await until(() => fan.seqs.length > seen + 20);
    expect(isUnbroken(fan.seqs)).toBe(true);
    await survivor.close();
  }, 60_000);

  it("keep a second instance's fans up to date without Redis, as during a rolling deploy", async () => {
    await reset();
    const options = { databaseUrl, redisUrl: null, ballIntervalMs: 1000 };
    const a = await launch(options);
    const b = await launch(options);
    const fan = b.watch("demo", 0);
    await until(() => fan.seqs.length >= 5);
    expect(isUnbroken(fan.seqs)).toBe(true);
    expect(Math.max(...fan.of("ball").slice(2).map((x) => fan.receivedAt.get(x.seq)! - Date.parse(x.at)))).toBeLessThan(1000);
    await Promise.all([a.close(), b.close()]);
  }, 60_000);
});
