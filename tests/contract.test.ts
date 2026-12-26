import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newMatchState, applyBall, currentInnings } from "../shared/cricket";
import { CHE, MUM } from "../shared/teams";
import type { Ball } from "../shared/types";
import { ADMIN, isUnbroken, launch, until } from "./helpers";

let app: Awaited<ReturnType<typeof launch>>;
beforeAll(async () => void (app = await launch({ ballIntervalMs: 60 })));
afterAll(() => app.close());

const latest = async (): Promise<Ball> =>
  until(async () =>
    (await app.call("GET", "/api/matches/demo/balls?since=0")).body.balls.at(
      -1,
    ),
  );

describe("auth and roles", () => {
  it("answers the health check", async () => {
    expect(await app.call("GET", "/api/health")).toEqual({
      status: 200,
      body: { status: "ok" },
    });
  });
  it("signs up, logs in and returns a token and user without the password hash", async () => {
    const signup = await app.call("POST", "/api/auth/signup", {
      email: "Asha@Test.dev",
      password: "secret123",
      name: "Asha",
    });
    expect(signup.status).toBe(201);
    expect(signup.body.user).toMatchObject({
      email: "asha@test.dev",
      name: "Asha",
      role: "fan",
    });
    const login = await app.call("POST", "/api/auth/login", {
      email: "asha@test.dev",
      password: "secret123",
    });
    expect(login.status).toBe(200);
    expect(login.body.token).toEqual(expect.any(String));
    expect(JSON.stringify(login.body)).not.toContain("hash");
    expect(
      (
        await app.call("POST", "/api/auth/signup", {
          email: "asha@test.dev",
          password: "secret123",
          name: "A",
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await app.call("POST", "/api/auth/login", {
          email: "asha@test.dev",
          password: "nope",
        })
      ).status,
    ).toBe(401);
  });
  it("ignores a role sent at sign-up", async () => {
    const { body } = await app.call("POST", "/api/auth/signup", {
      email: "sneaky@test.dev",
      password: "secret123",
      name: "S",
      role: "admin",
    });
    expect(body.user.role).toBe("fan");
    expect(
      (await app.call("POST", "/api/matches/demo/simulate", {}, body.token))
        .status,
    ).toBe(403);
  });
  it("rejects bad input, bad JSON and bad tokens", async () => {
    expect(
      (
        await app.call("POST", "/api/auth/signup", {
          email: "x",
          password: "1",
          name: "",
        })
      ).status,
    ).toBe(400);
    expect((await app.call("POST", "/api/auth/signup")).status).toBe(400);
    expect(
      (await app.call("GET", "/api/auth/me", undefined, "junk")).status,
    ).toBe(401);
    expect((await app.call("GET", "/api/nope")).status).toBe(404);
  });
  it("lets only an admin start a match", async () => {
    expect((await app.call("POST", "/api/matches/derby/simulate")).status).toBe(
      401,
    );
    const { body: admin } = await app.call("POST", "/api/auth/login", ADMIN);
    expect(
      (await app.call("POST", "/api/matches/derby/simulate", {}, admin.token))
        .body,
    ).toMatchObject({ status: "live", started: true });
    expect(
      (await app.call("POST", "/api/matches/demo/simulate", {}, admin.token))
        .body,
    ).toMatchObject({ status: "live", started: false });
    expect(
      (await app.call("POST", "/api/matches/nope/simulate", {}, admin.token))
        .status,
    ).toBe(404);
    await until(
      async () =>
        (await app.call("GET", "/api/matches/derby/balls")).body.balls.length >
        2,
    );
  });
});

describe("live feed", () => {
  it("lists matches, with demo live", async () => {
    const { body } = await app.call("GET", "/api/matches");
    expect(body.matches.find((m: any) => m.id === "demo").status).toBe("live");
  });
  it("returns every ball after since, in order and without gaps", async () => {
    await until(async () => (await latest()).seq > 12);
    const { balls } = (await app.call("GET", "/api/matches/demo/balls?since=5"))
      .body;
    expect(balls[0].seq).toBe(6);
    expect(isUnbroken(balls.map((b: Ball) => b.seq))).toBe(true);
    expect(
      (await app.call("GET", "/api/matches/demo/balls?since=999999")).body
        .balls,
    ).toEqual([]);
    expect(
      (await app.call("GET", "/api/matches/demo/balls?since=abc")).status,
    ).toBe(400);
    expect((await app.call("GET", "/api/matches/nope/balls")).status).toBe(404);
  });
  it("gives a scoreboard that matches the balls, each with a line of commentary", async () => {
    const { match } = (await app.call("GET", "/api/matches/demo")).body;
    const { balls } = (
      await app.call("GET", `/api/matches/demo/balls?since=${match.startSeq}`)
    ).body as { balls: Ball[] };
    const state = newMatchState(MUM, CHE, match.game);
    for (const ball of balls.filter((b) => b.game === match.game)) {
      applyBall(state, ball);
      expect(ball.commentary.length).toBeGreaterThan(5);
      if (ball.seq === match.latestSeq) {
        const inn = currentInnings(state);
        expect(match.innings.at(-1)).toMatchObject({
          runs: inn.runs,
          wickets: inn.wickets,
          legal: inn.legal,
        });
      }
    }
  });
});

describe("predictions", () => {
  const predict = (token: string | undefined, body: unknown) =>
    app.call("POST", "/api/matches/demo/predictions", body, token);

  it("needs a login and valid values", async () => {
    const { token } = await app.fan();
    expect(
      (await predict(undefined, { innings: 1, over: 5, bucket: "0-5" })).status,
    ).toBe(401);
    for (const bad of [
      { bucket: "7-9" },
      { over: 0 },
      { over: 21 },
      { innings: 3 },
      { over: "5" },
    ]) {
      expect(
        (await predict(token, { innings: 1, over: 5, bucket: "0-5", ...bad }))
          .status,
      ).toBe(400);
    }
  });

  it("locks started overs, refuses a second prediction, and scores after the over", async () => {
    const { token, user } = await app.fan("Punter");
    const now = await until(async () => {
      const ball = await latest();
      return ball.over < 15 && ball;
    });
    const over = now.over + 2;
    expect(
      (
        await predict(token, {
          innings: now.innings,
          over: now.over,
          bucket: "0-5",
        })
      ).body.error.code,
    ).toBe("over_locked");

    // Many at once: the database must let exactly one through.
    const results = await Promise.all(
      ["0-5", "6-10", "11+", "6-10", "0-5"].map((bucket) =>
        predict(token, { innings: now.innings, over, bucket }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      201, 409, 409, 409, 409,
    ]);
    const { bucket, game } = results.find((r) => r.status === 201)!.body
      .prediction;

    const mine = await until(async () => {
      const { body } = await app.call(
        "GET",
        "/api/matches/demo/predictions",
        undefined,
        token,
      );
      return body.predictions[0].status !== "pending" && body.predictions[0];
    });
    if (mine.status === "void") return; // All out before the over began.
    const { balls } = (await app.call("GET", "/api/matches/demo/balls?since=0"))
      .body as { balls: Ball[] };
    const runs = balls
      .filter(
        (b) => b.game === game && b.innings === now.innings && b.over === over,
      )
      .reduce((n, b) => n + b.runs, 0);
    const order = ["0-5", "6-10", "11+"];
    const actual = runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
    const expected = [10, 3, 0][Math.abs(order.indexOf(bucket) - actual)];
    expect(mine).toMatchObject({ status: "scored", runs, points: expected });
    const { leaderboard } = (
      await app.call("GET", "/api/matches/demo/leaderboard")
    ).body;
    expect(leaderboard.find((r: any) => r.userId === user.id)).toMatchObject({
      name: "Punter",
      points: expected,
    });
  });
});

describe("chat", () => {
  const say = (token: string | undefined, text: unknown) =>
    app.call("POST", "/api/matches/demo/chat", { text }, token);

  it("reaches every fan live and is saved", async () => {
    const { token } = await app.fan("Meera");
    const watcher = app.watch("demo");
    await until(() => watcher.of("hello").length);
    expect((await say(token, "What a shot!")).status).toBe(201);
    const [{ message }] = await until(
      () => watcher.of("chat").length > 0 && watcher.of("chat"),
    );
    expect(message).toMatchObject({ name: "Meera", text: "What a shot!" });
    expect(
      (await app.call("GET", "/api/matches/demo/chat")).body.messages.at(-1)
        .text,
    ).toBe("What a shot!");
    watcher.close();
  });
  it("blocks abuse with 422, empty text with 400 and strangers with 401", async () => {
    const { token } = await app.fan();
    expect((await say(token, "you are a fucking idiot")).status).toBe(422);
    expect((await say(token, "   ")).status).toBe(400);
    expect((await say(undefined, "hi")).status).toBe(401);
  });
  it("allows 5 messages in 10 seconds and answers the 6th with 429", async () => {
    const { token } = await app.fan();
    const statuses = await Promise.all(
      Array.from({ length: 6 }, (_, i) => say(token, `message ${i}`)),
    );
    expect(statuses.map((r) => r.status).sort()).toEqual([
      201, 201, 201, 201, 201, 429,
    ]);
  });
});

describe("ask the match", () => {
  const ask = async (question: string) =>
    (await app.call("POST", "/api/matches/demo/ask", { question })).body;

  it("answers from stored balls, with the right top scorer", async () => {
    await until(async () => (await latest()).seq > 30);
    // The match moves on between two requests, so compare on a moment when it did not.
    await until(async () => {
      const before = (await app.call("GET", "/api/matches/demo")).body.match;
      const { answer } = await ask("who is the top scorer?");
      const { balls } = (
        await app.call(
          "GET",
          `/api/matches/demo/balls?since=${before.startSeq}`,
        )
      ).body as { balls: Ball[] };
      if (balls.at(-1)?.seq !== before.latestSeq) return false;
      const runs = new Map<string, number>();
      for (const b of balls)
        runs.set(b.striker, (runs.get(b.striker) ?? 0) + b.runsBat);
      const best = Math.max(...runs.values());
      for (const [name, r] of runs)
        if (r === best) expect(answer).toContain(name);
      expect(answer).toContain(String(best));
      return true;
    });
  });
  it("refuses what the data cannot answer", async () => {
    for (const q of [
      "Who won the 2011 World Cup?",
      "What will the final score be?",
      "What is the weather like?",
      "Who is the prime minister?",
      "What is Kulkarni's career average?",
    ]) {
      const { answer, answered } = await ask(q);
      expect(answered).toBe(false);
      expect(answer).not.toMatch(/\d/);
    }
  });
  it("rejects an empty question", async () =>
    expect(
      (await app.call("POST", "/api/matches/demo/ask", { question: "" }))
        .status,
    ).toBe(400));
});
