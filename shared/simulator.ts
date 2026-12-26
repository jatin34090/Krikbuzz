import {
  currentInnings,
  formatOvers,
  type InningsState,
  type MatchState,
} from "./cricket";
import type { Ball, ExtraType, Wicket, WicketKind } from "./types";

export type Rng = () => number;

function pick<T>(rng: Rng, options: readonly (readonly [T, number])[]): T {
  let roll = rng() * options.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [value, weight] of options) if ((roll -= weight) < 0) return value;
  return options[options.length - 1][0];
}

const oneOf = <T>(rng: Rng, items: readonly T[]) =>
  items[Math.floor(rng() * items.length)];

/** Four overs each, never two in a row. Taking the least-used bowler keeps six bowlers inside the cap. */
function chooseBowler(inn: InningsState, rng: Rng): string {
  if (inn.legal % 6 !== 0 && inn.currentBowler) return inn.currentBowler;
  // A wide or no-ball first up leaves legal at a multiple of six with the over already under way.
  if (inn.currentBowler && inn.currentBowler !== inn.lastBowler)
    return inn.currentBowler;
  const overs = (name: string) =>
    Math.floor((inn.bowlers.find((b) => b.name === name)?.legal ?? 0) / 6);
  const eligible = inn.bowling.players
    .slice(5)
    .filter((name) => name !== inn.lastBowler && overs(name) < 4);
  const fewest = Math.min(...eligible.map(overs));
  return oneOf(
    rng,
    eligible.filter((name) => overs(name) === fewest),
  );
}

type Outcome = 0 | 1 | 2 | 3 | 4 | 6 | "W" | ExtraType;

function outcomeWeights(inn: InningsState): [Outcome, number][] {
  const over = Math.floor(inn.legal / 6) + 1;
  const tail = inn.wickets >= 7;
  if (over <= 6)
    return [
      [0, 36],
      [1, 30],
      [2, 6],
      [3, 1],
      [4, 14],
      [6, 5],
      ["W", 4],
      ["wide", 3],
      ["noball", 0.6],
      ["legbye", 1.2],
      ["bye", 0.5],
    ];
  if (over <= 15)
    return [
      [0, 28],
      [1, 42],
      [2, 8],
      [3, 0.6],
      [4, 9],
      [6, 5],
      ["W", tail ? 7 : 4.5],
      ["wide", 2.5],
      ["noball", 0.5],
      ["legbye", 1.5],
      ["bye", 0.5],
    ];
  return [
    [0, 24],
    [1, 34],
    [2, 9],
    [3, 0.6],
    [4, 12],
    [6, 10],
    ["W", tail ? 10 : 8],
    ["wide", 4],
    ["noball", 0.8],
    ["legbye", 1.2],
    ["bye", 0.6],
  ];
}

const LENGTHS = [
  "full",
  "good length",
  "short of a length",
  "short",
  "yorker",
] as const;
const SHOTS: Record<string, { shot: string; zones: string[] }[]> = {
  attack: [
    { shot: "cover drive", zones: ["extra cover"] },
    { shot: "straight drive", zones: ["long-off", "long-on"] },
    { shot: "pull", zones: ["deep midwicket", "deep square leg"] },
    { shot: "cut", zones: ["deep point"] },
    { shot: "slog sweep", zones: ["deep midwicket"] },
    { shot: "flick", zones: ["fine leg", "deep square leg"] },
  ],
  run: [
    { shot: "push", zones: ["mid-off", "cover"] },
    { shot: "flick", zones: ["square leg", "midwicket"] },
    { shot: "late cut", zones: ["third man"] },
    { shot: "clip", zones: ["midwicket", "long-on"] },
  ],
  dot: [
    { shot: "defensive block", zones: ["the pitch"] },
    { shot: "play and miss", zones: ["the keeper"] },
    { shot: "drive", zones: ["mid-off", "cover"] },
  ],
};

/** Invents the next delivery from the state so far. It never changes the state: applyBall does that. */
export function nextDelivery(
  state: MatchState,
  matchId: string,
  seq: number,
  rng: Rng = Math.random,
): Ball {
  const inn = currentInnings(state);
  const bowler = chooseBowler(inn, rng);
  let outcome = pick(rng, outcomeWeights(inn));

  let wicket: Wicket | null = null;
  if (outcome === "W") {
    // Off a free hit only a run out counts.
    const kind = inn.freeHit
      ? "runout"
      : pick<WicketKind>(rng, [
          ["caught", 58],
          ["bowled", 20],
          ["lbw", 11],
          ["runout", 7],
          ["stumped", 4],
        ]);
    const keeper = inn.bowling.players[4];
    const others = inn.bowling.players.filter((p) => p !== keeper);
    wicket = {
      kind,
      out: kind === "runout" && rng() < 0.5 ? inn.nonStriker : inn.striker,
      fielder:
        kind === "bowled" || kind === "lbw"
          ? null
          : kind === "stumped"
            ? keeper
            : oneOf(rng, others),
    };
    outcome = 0;
  }

  const extraType = typeof outcome === "string" ? (outcome as ExtraType) : null;
  let runsBat = typeof outcome === "number" ? outcome : 0;
  let extraRuns = 0;
  if (extraType === "wide")
    extraRuns = pick(rng, [
      [1, 92],
      [2, 5],
      [5, 3],
    ]);
  if (extraType === "noball") {
    extraRuns = 1;
    runsBat = pick(rng, [
      [0, 45],
      [1, 30],
      [4, 15],
      [6, 10],
    ]);
  }
  if (extraType === "bye" || extraType === "legbye")
    extraRuns = pick(rng, [
      [1, 80],
      [2, 8],
      [4, 12],
    ]);

  const legal = extraType !== "wide" && extraType !== "noball";
  const runs = runsBat + extraRuns;
  const { length, shot, zone } = describe(rng, runsBat, extraType, wicket);

  return {
    matchId,
    seq,
    game: state.game,
    innings: inn.innings,
    over: Math.floor(inn.legal / 6) + 1,
    ball: (inn.legal % 6) + 1,
    batting: inn.batting.code,
    bowling: inn.bowling.code,
    striker: inn.striker,
    nonStriker: inn.nonStriker,
    bowler,
    runsBat,
    extraType,
    extraRuns,
    runs,
    legal,
    freeHit: inn.freeHit,
    wicket,
    length,
    shot,
    zone,
    score: {
      runs: inn.runs + runs,
      wickets: inn.wickets + (wicket ? 1 : 0),
      overs: formatOvers(inn.legal + (legal ? 1 : 0)),
    },
    target: inn.target,
    commentary: "",
    commentarySource: "auto",
    at: new Date().toISOString(),
  };
}

function describe(
  rng: Rng,
  runsBat: number,
  extra: ExtraType | null,
  wicket: Wicket | null,
) {
  if (extra === "wide")
    return {
      length: oneOf(rng, ["short", "full"]),
      shot: "no shot",
      zone: oneOf(rng, ["down leg", "outside off"]),
    };
  if (extra === "bye" || extra === "legbye")
    return {
      length: "good length",
      shot: "missed",
      zone: extra === "bye" ? "past the keeper" : "off the pads",
    };
  if (wicket?.kind === "bowled")
    return {
      length: oneOf(rng, ["yorker", "full"]),
      shot: "missed",
      zone: "into the stumps",
    };
  if (wicket?.kind === "lbw")
    return { length: "full", shot: "missed", zone: "on the pads" };
  if (wicket?.kind === "stumped")
    return { length: "good length", shot: "charge", zone: "past the bat" };
  const group =
    wicket?.kind === "caught" || runsBat >= 4
      ? "attack"
      : runsBat > 0 || wicket
        ? "run"
        : "dot";
  const { shot, zones } = oneOf(rng, SHOTS[group]);
  return { length: oneOf(rng, LENGTHS), shot, zone: oneOf(rng, zones) };
}
