import { describe, expect, it } from "vitest";
import {
  applyBall,
  bucketFor,
  currentInnings,
  formatOvers,
  newMatchState,
  nextOver,
  pointsFor,
  runRate,
} from "../shared/cricket";
import { nextDelivery } from "../shared/simulator";
import { CHE, MUM } from "../shared/teams";
import type { Ball } from "../shared/types";

function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function play(seed: number) {
  const rng = seeded(seed);
  const state = newMatchState(MUM, CHE, seed);
  const balls: Ball[] = [];
  while (!state.done) {
    const ball = nextDelivery(state, "demo", balls.length + 1, rng);
    applyBall(state, ball);
    balls.push(ball);
  }
  return { state, balls };
}

/** One ball with only the interesting parts given. */
function bowl(
  state: ReturnType<typeof newMatchState>,
  part: Partial<Ball>,
): Ball {
  const base = nextDelivery(state, "demo", 1, () => 0);
  const ball: Ball = {
    ...base,
    wicket: null,
    extraType: null,
    extraRuns: 0,
    runsBat: 0,
    legal: true,
    ...part,
  };
  ball.runs = ball.runsBat + ball.extraRuns;
  applyBall(state, ball);
  return ball;
}

describe("scoring rules", () => {
  it("does not count wides and no-balls as legal balls", () => {
    const state = newMatchState(MUM, CHE, 1);
    bowl(state, { extraType: "wide", extraRuns: 1, legal: false });
    bowl(state, {
      extraType: "noball",
      extraRuns: 1,
      runsBat: 4,
      legal: false,
    });
    bowl(state, { runsBat: 1 });
    const inn = currentInnings(state);
    expect([inn.runs, formatOvers(inn.legal)]).toEqual([7, "0.1"]);
    expect(inn.batters[0]).toMatchObject({ runs: 5, balls: 2, fours: 1 });
    expect(inn.bowlers[0]).toMatchObject({ runs: 7, legal: 1 });
  });

  it("does not charge byes and leg byes to the bowler", () => {
    const state = newMatchState(MUM, CHE, 1);
    bowl(state, { extraType: "bye", extraRuns: 4 });
    bowl(state, { extraType: "legbye", extraRuns: 1 });
    const inn = currentInnings(state);
    expect(inn.runs).toBe(5);
    expect(inn.bowlers[0].runs).toBe(0);
    expect(inn.striker).toBe(MUM.players[1]);
  });

  it("changes strike on odd runs and at the end of the over, and counts a maiden", () => {
    const state = newMatchState(MUM, CHE, 1);
    bowl(state, { runsBat: 1 });
    expect(currentInnings(state).striker).toBe(MUM.players[1]);
    const maiden = newMatchState(MUM, CHE, 1);
    for (let i = 0; i < 6; i++) bowl(maiden, {});
    expect(currentInnings(maiden).striker).toBe(MUM.players[1]);
    expect(currentInnings(maiden).bowlers[0].maidens).toBe(1);
  });

  it("credits a run out to nobody and can remove the non-striker", () => {
    const state = newMatchState(MUM, CHE, 1);
    bowl(state, {
      wicket: { kind: "runout", out: MUM.players[1], fielder: CHE.players[0] },
    });
    const inn = currentInnings(state);
    expect(inn.wickets).toBe(1);
    expect(inn.bowlers[0].wickets).toBe(0);
    expect([inn.striker, inn.nonStriker]).toEqual([
      MUM.players[0],
      MUM.players[2],
    ]);
  });

  it("works out the run rate from legal balls", () => {
    expect(runRate(50, 30)).toBe(10);
    expect(runRate(5, 0)).toBe(0);
  });
});

describe("prediction points", () => {
  it("uses the buckets from the brief", () => {
    expect([0, 5, 6, 10, 11, 36].map(bucketFor)).toEqual([
      "0-5",
      "0-5",
      "6-10",
      "6-10",
      "11+",
      "11+",
    ]);
  });
  it("gives 10 for right, 3 for one away, 0 for two away", () => {
    expect([
      pointsFor("6-10", "6-10"),
      pointsFor("0-5", "6-10"),
      pointsFor("11+", "6-10"),
      pointsFor("0-5", "11+"),
    ]).toEqual([10, 3, 3, 0]);
  });
});

describe("simulated matches", () => {
  const matches = Array.from({ length: 300 }, (_, i) => play(i + 1));

  it("adds up, recomputed independently from the raw balls", () => {
    for (const { state, balls } of matches) {
      for (const inn of state.innings) {
        const mine = balls.filter((b) => b.innings === inn.innings);
        expect(inn.runs).toBe(mine.reduce((n, b) => n + b.runs, 0));
        expect(inn.legal).toBe(
          mine.filter((b) => b.extraType !== "wide" && b.extraType !== "noball")
            .length,
        );
        expect(inn.wickets).toBe(mine.filter((b) => b.wicket).length);
        const extras = Object.values(inn.extras).reduce((a, b) => a + b, 0);
        expect(inn.batters.reduce((n, b) => n + b.runs, 0) + extras).toBe(
          inn.runs,
        );
        expect(
          inn.bowlers.reduce((n, b) => n + b.runs, 0) +
            inn.extras.bye +
            inn.extras.legbye,
        ).toBe(inn.runs);
        expect(inn.overRuns.reduce((a, b) => a + b, 0)).toBe(inn.runs);
        expect(mine.at(-1)!.score).toEqual({
          runs: inn.runs,
          wickets: inn.wickets,
          overs: formatOvers(inn.legal),
        });
      }
    }
  });

  it("follows the laws: 20 overs, 10 wickets, 4 overs a bowler, no bowler twice running", () => {
    for (const { state, balls } of matches) {
      for (const inn of state.innings) {
        expect(inn.legal).toBeLessThanOrEqual(120);
        expect(inn.wickets).toBeLessThanOrEqual(10);
        for (const b of inn.bowlers) expect(b.legal).toBeLessThanOrEqual(24);
        const byOver = new Map<number, Set<string>>();
        for (const b of balls.filter((x) => x.innings === inn.innings))
          byOver.set(b.over, (byOver.get(b.over) ?? new Set()).add(b.bowler));
        const bowlers = [...byOver.values()];
        expect(bowlers.every((s) => s.size === 1)).toBe(true);
        bowlers.forEach(
          (s, i) => i && expect([...s][0]).not.toBe([...bowlers[i - 1]][0]),
        );
      }
      for (const b of balls)
        if (b.freeHit && b.wicket) expect(b.wicket.kind).toBe("runout");
      expect(state.result).toBeTruthy();
      expect(nextOver(state)).toBeNull();
    }
  });
});
