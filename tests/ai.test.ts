import { describe, expect, it } from "vitest";
import { applyBall, newMatchState } from "../shared/cricket";
import { nextDelivery } from "../shared/simulator";
import { CHE, MUM } from "../shared/teams";
import type { Ball } from "../shared/types";
import { findPlayer, routeByRules } from "../server/ai/ask";
import {
  autoLine,
  fillTemplate,
  isFaithful,
  signature,
  toTemplate,
} from "../server/ai/commentary";
import { Llm } from "../server/ai/llm";
import { isObviousAbuse } from "../server/ai/moderation";
import { numbersIn } from "../server/ai/numbers";
import { summarise } from "../server/ai/summary";
import { fakeLlm } from "./helpers";

const squads = [...MUM.players, ...CHE.players];

function match() {
  const state = newMatchState(MUM, CHE, 1);
  const balls: Ball[] = [];
  while (!state.done) {
    const ball = nextDelivery(state, "demo", balls.length + 1);
    applyBall(state, ball);
    balls.push(ball);
  }
  return { state, balls };
}

describe("commentary guardrails", () => {
  const sample = {
    ...match().balls[0],
    striker: "Aarav Kulkarni",
    nonStriker: "Dev Salvi",
    bowler: "Naveen Joseph",
    wicket: null,
    extraType: null,
    extraRuns: 0,
  } as Ball;
  const four: Ball = {
    ...sample,
    runs: 4,
    runsBat: 4,
    shot: "pull",
    zone: "deep midwicket",
    length: "short",
  };
  const dot: Ball = { ...sample, runs: 0, runsBat: 0 };

  it("accepts a line that sticks to the ball", () => {
    expect(
      isFaithful(
        "Joseph drops short and Kulkarni pulls it away for four!",
        four,
        squads,
      ),
    ).toBe(true);
    expect(
      isFaithful(
        "Joseph to Kulkarni, driven through third man for 4",
        four,
        squads,
      ),
    ).toBe(true);
  });
  it.each([
    [
      "an invented milestone",
      "Kulkarni brings up his fifty with a pull!",
      four,
    ],
    ["an invented score", "Pulled away for four, Mumbai are 87 now", four],
    ["the wrong runs", "Kulkarni launches it for six!", four],
    ["a wicket that did not happen", "Joseph gets the wicket he wanted", dot],
    ["a boundary off a dot ball", "Kulkarni finds the boundary", dot],
    ["a claim about earlier balls", "Joseph beats Kulkarni again, no run", dot],
    ["a player who was not involved", "Pandi to Kulkarni, no run there", dot],
  ])("rejects %s", (_, text, ball) =>
    expect(isFaithful(text, ball, squads)).toBe(false),
  );

  it("writes fallback lines that pass the same check, for every kind of ball", () => {
    for (let i = 0; i < 40; i++)
      for (const ball of match().balls) {
        const line = autoLine(ball);
        expect(line).not.toMatch(/undefined|null/);
        if (!isFaithful(line, ball, squads))
          throw new Error(`${line} ${JSON.stringify(ball)}`);
      }
  });
  it("reuses a line with the names of the new ball, and only for a matching ball", () => {
    const template = toTemplate(
      "Joseph drops short and Kulkarni pulls it for four",
      four,
    )!;
    const other: Ball = {
      ...four,
      striker: "Rohan Merchant",
      bowler: "Dinesh Pandi",
    };
    expect(signature(other)).toBe(signature(four));
    expect(signature(dot)).not.toBe(signature(four));
    expect(fillTemplate(template, other)).toBe(
      "Pandi drops short and Merchant pulls it for four",
    );
    expect(toTemplate("Another four for Kulkarni this over", four)).toBeNull();
  });
  it("spots numbers written as words", () =>
    expect(numbersIn("two sixes and a 12.5 rate at third man")).toEqual([
      12.5, 2, 6,
    ]));
});

describe("ask routing without a model", () => {
  it.each([
    ["who is the top scorer?", "top_scorer"],
    ["Who scored the most runs", "top_scorer"],
    ["what's the score", "score"],
    ["how many runs do they need to win?", "chase"],
    ["who has taken the most wickets", "best_bowler"],
    ["what is the current run rate", "run_rate"],
    ["what is the required run rate", "chase"],
    ["how many sixes have been hit", "boundaries"],
    ["how many extras", "extras"],
    ["who is batting", "at_crease"],
    ["who is bowling now?", "current_bowler"],
    ["how many wickets have fallen", "wickets"],
    ["what happened in over 5", "over"],
    ["runs in the 3rd over", "over"],
    ["how many overs are left", "overs_left"],
    ["how is Kulkarni doing", "player"],
    ["how many runs has Aarav Kulkarni scored", "player"],
    ["who hit the most sixes", "most_sixes"],
    ["who is winning", "result"],
    ["what is the partnership", "partnership"],
    ["when was the last wicket", "last_wicket"],
  ])("%s", (question, tool) =>
    expect(routeByRules(question, MUM, CHE)?.tool).toBe(tool),
  );
  it("does not guess at things it does not know", () => {
    for (const q of [
      "what is the capital of France",
      "write me a poem",
      "how is Kohli doing",
    ])
      expect(routeByRules(q, MUM, CHE)).toBeNull();
  });
  it("finds players by surname and refuses strangers", () => {
    expect(findPlayer("how is merchant going", [MUM, CHE])).toBe(
      "Rohan Merchant",
    );
    expect(findPlayer("Virat Kohli", [MUM, CHE])).toBeNull();
  });
});

describe("moderation word list", () => {
  it.each([
    "fuck you",
    "f u c k off",
    "fuuuuck this",
    "you are such an idiot",
    "I will kill you",
    "tu chutiya hai",
    "b1tch",
    "f**k off",
    "go kill yourself",
    "sh!t player",
    "m@darchod",
  ])("blocks %s", (t) => expect(isObviousAbuse(t)).toBe(true));
  it.each([
    "What a killer ball!",
    "Kulkarni smashed it",
    "I bet this chat hit 5000",
    "worst over ever, drop him",
    "Kya shot hai yaar!",
    "come on Mumbai 💙",
    "that class catch was massive",
    "you beauty!",
    "Scunthorpe fans here",
    "Randiv bowled well",
    "I will be so happy",
    "are you watching the pitch, assam boys",
  ])("allows %s", (t) => expect(isObviousAbuse(t)).toBe(false));
});

describe("model failover", () => {
  it("gives the next model a turn when the first one stalls", async () => {
    const [slow, quick] = [await fakeLlm(), await fakeLlm()];
    slow.state.delayMs = 3000;
    quick.state.respond = () => ({ from: "quick" });
    const reply = await new Llm([slow.target, quick.target]).json({
      system: "",
      user: "{}",
      maxTokens: 10,
      timeoutMs: 1000,
    });
    expect(reply).toEqual({ from: "quick" });
    slow.close();
    quick.close();
  });
});

describe("quota", () => {
  it("does not let commentary spend the fast model's quota when the strong one runs out", async () => {
    const [fast, strong] = [await fakeLlm(), await fakeLlm()];
    const llm = new Llm([fast.target, strong.target]);
    strong.state.status = 429;
    const ask = { system: "", user: "{}", maxTokens: 10, timeoutMs: 1000 };
    for (let i = 0; i < 3; i++)
      expect(await llm.json({ ...ask, preferQuality: true })).toBeNull();
    expect(fast.state.calls).toBe(0);
    expect(await llm.json(ask)).toEqual({});
    fast.close();
    strong.close();
  });
});

describe("time limits", () => {
  it("calls the first model whether the limit is odd or even", async () => {
    const [first, second] = [await fakeLlm(), await fakeLlm()];
    const llm = new Llm([first.target, second.target]);
    for (let ms = 2000; ms < 2020; ms++)
      await llm.json({ system: "", user: "{}", maxTokens: 10, timeoutMs: ms });
    expect([first.state.calls, second.state.calls]).toEqual([20, 0]);
    first.close();
    second.close();
  });
});

describe("innings summary", () => {
  it("falls back to facts when the model invents or misattributes a figure", async () => {
    const llm = await fakeLlm();
    const inn = match().state.innings[0];
    const client = new Llm([llm.target]);
    llm.state.respond = (_s, facts) => ({
      headline: facts[0].text,
      highlights: [1, 2, 3].map((n) => ({ fact: n, text: facts[n].text })),
    });
    expect((await summarise(client, 1, inn)).source).toBe("ai");
    // Right number, wrong fact: highlight 1 borrows the sentence of fact 2.
    llm.state.respond = (_s, facts) => ({
      headline: facts[0].text,
      highlights: [
        { fact: 1, text: facts[2].text },
        { fact: 2, text: facts[1].text },
        { fact: 3, text: facts[3].text },
      ],
    });
    expect((await summarise(client, 1, inn)).source).toBe("auto");
    llm.state.respond = (_s, facts) => ({
      headline: "A record 999 runs!",
      highlights: [1, 2, 3].map((n) => ({ fact: n, text: facts[n].text })),
    });
    const summary = await summarise(client, 1, inn);
    expect(summary.source).toBe("auto");
    expect(summary.highlights).toHaveLength(3);
    llm.close();
  });
});
