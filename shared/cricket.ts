import { BUCKETS, type Ball, type Bucket, type ExtraType, type Team } from "./types";

export const OVERS = 20;
export const MAX_WICKETS = 10;

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  /** null while not out */
  howOut: string | null;
}

export interface BowlerLine {
  name: string;
  legal: number;
  runs: number;
  wickets: number;
  maidens: number;
  dots: number;
}

export interface FallOfWicket {
  wicket: number;
  runs: number;
  overs: string;
  out: string;
  howOut: string;
}

export interface InningsState {
  innings: 1 | 2;
  batting: Team;
  bowling: Team;
  runs: number;
  wickets: number;
  legal: number;
  extras: Record<ExtraType, number>;
  batters: BatterLine[];
  bowlers: BowlerLine[];
  fow: FallOfWicket[];
  /** Runs per over, index 0 = over 1. */
  overRuns: number[];
  /** Runs charged to the bowler in the over in progress, for maidens. */
  overConceded: number;
  striker: string;
  nonStriker: string;
  nextBatter: number;
  lastBowler: string | null;
  currentBowler: string | null;
  freeHit: boolean;
  partnership: { runs: number; balls: number };
  target: number | null;
  done: boolean;
}

export interface MatchState {
  game: number;
  innings: InningsState[];
  done: boolean;
  result: string | null;
}

export const formatOvers = (legal: number) => `${Math.floor(legal / 6)}.${legal % 6}`;

export const runRate = (runs: number, legal: number) => (legal === 0 ? 0 : (runs * 6) / legal);

export const bucketFor = (runs: number): Bucket => (runs <= 5 ? "0-5" : runs <= 10 ? "6-10" : "11+");

/** 10 for the right bucket, 3 for a neighbouring one, otherwise 0. */
export function pointsFor(predicted: Bucket, actual: Bucket): number {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

function newInnings(innings: 1 | 2, batting: Team, bowling: Team, target: number | null): InningsState {
  const line = (name: string): BatterLine => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, howOut: null });
  return {
    innings, batting, bowling, target,
    runs: 0, wickets: 0, legal: 0,
    extras: { wide: 0, noball: 0, bye: 0, legbye: 0 },
    batters: [line(batting.players[0]), line(batting.players[1])],
    bowlers: [], fow: [], overRuns: [], overConceded: 0,
    striker: batting.players[0], nonStriker: batting.players[1], nextBatter: 2,
    lastBowler: null, currentBowler: null, freeHit: false,
    partnership: { runs: 0, balls: 0 }, done: false,
  };
}

/** The teams take turns to bat first from one game to the next. */
export function newMatchState(home: Team, away: Team, game: number): MatchState {
  const [first, second] = game % 2 === 1 ? [home, away] : [away, home];
  return { game, innings: [newInnings(1, first, second, null)], done: false, result: null };
}

export const currentInnings = (state: MatchState) => state.innings[state.innings.length - 1];

export function describeWicket(ball: Ball): string {
  const w = ball.wicket!;
  switch (w.kind) {
    case "bowled": return `b ${ball.bowler}`;
    case "lbw": return `lbw b ${ball.bowler}`;
    case "caught": return w.fielder === ball.bowler ? `c & b ${ball.bowler}` : `c ${w.fielder} b ${ball.bowler}`;
    case "stumped": return `st ${w.fielder} b ${ball.bowler}`;
    case "runout": return `run out (${w.fielder})`;
  }
}

/** Applies one ball in place. Used by the simulator, the API and the browser, so they cannot disagree. */
export function applyBall(state: MatchState, ball: Ball): void {
  const inn = currentInnings(state);
  if (state.done || ball.innings !== inn.innings) {
    throw new Error(`Ball ${ball.seq} is for innings ${ball.innings}, but the match is at innings ${inn.innings}`);
  }

  const batter = inn.batters.find((b) => b.name === ball.striker)!;
  let bowler = inn.bowlers.find((b) => b.name === ball.bowler);
  if (!bowler) {
    bowler = { name: ball.bowler, legal: 0, runs: 0, wickets: 0, maidens: 0, dots: 0 };
    inn.bowlers.push(bowler);
  }

  inn.currentBowler = ball.bowler;
  inn.runs += ball.runs;
  inn.overRuns[ball.over - 1] = (inn.overRuns[ball.over - 1] ?? 0) + ball.runs;
  if (ball.extraType) inn.extras[ball.extraType] += ball.extraRuns;

  // A wide is not a ball faced; a no-ball is.
  batter.runs += ball.runsBat;
  if (ball.extraType !== "wide") batter.balls += 1;
  if (ball.runsBat === 4) batter.fours += 1;
  if (ball.runsBat === 6) batter.sixes += 1;

  // Byes and leg byes are not charged to the bowler.
  const conceded = ball.runsBat + (ball.extraType === "wide" || ball.extraType === "noball" ? ball.extraRuns : 0);
  bowler.runs += conceded;
  inn.overConceded += conceded;
  if (ball.legal) {
    inn.legal += 1;
    bowler.legal += 1;
    if (ball.runs === 0) bowler.dots += 1;
  }
  inn.partnership.runs += ball.runs;
  if (ball.extraType !== "wide") inn.partnership.balls += 1;

  // Runs actually run between the wickets decide who is on strike.
  const penalty = ball.extraType === "wide" || ball.extraType === "noball" ? 1 : 0;
  const ran = ball.runsBat + ball.extraRuns - penalty;
  if (ran % 2 === 1) swapStrike(inn);

  if (ball.wicket) {
    const out = inn.batters.find((b) => b.name === ball.wicket!.out)!;
    out.howOut = describeWicket(ball);
    inn.wickets += 1;
    if (ball.wicket.kind !== "runout") bowler.wickets += 1;
    inn.fow.push({ wicket: inn.wickets, runs: inn.runs, overs: formatOvers(inn.legal), out: out.name, howOut: out.howOut });
    inn.partnership = { runs: 0, balls: 0 };
    const incoming = inn.batting.players[inn.nextBatter];
    if (incoming) {
      inn.batters.push({ name: incoming, runs: 0, balls: 0, fours: 0, sixes: 0, howOut: null });
      inn.nextBatter += 1;
      if (inn.striker === out.name) inn.striker = incoming;
      else inn.nonStriker = incoming;
    }
  }

  // A free hit carries over if the free-hit ball is itself a wide.
  if (ball.extraType === "noball") inn.freeHit = true;
  else if (ball.legal) inn.freeHit = false;

  if (ball.legal && inn.legal % 6 === 0) {
    if (inn.overConceded === 0) bowler.maidens += 1;
    inn.overConceded = 0;
    inn.lastBowler = ball.bowler;
    swapStrike(inn);
  }

  const chased = inn.target !== null && inn.runs >= inn.target;
  if (inn.wickets >= MAX_WICKETS || inn.legal >= OVERS * 6 || chased) {
    inn.done = true;
    if (inn.innings === 1) {
      state.innings.push(newInnings(2, inn.bowling, inn.batting, inn.runs + 1));
    } else {
      state.done = true;
      state.result = resultText(state.innings[0], inn);
    }
  }
}

function swapStrike(inn: InningsState) {
  [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
}

function resultText(first: InningsState, second: InningsState): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (second.runs > first.runs) return `${second.batting.name} won by ${plural(MAX_WICKETS - second.wickets, "wicket")}`;
  if (second.runs < first.runs) return `${first.batting.name} won by ${plural(first.runs - second.runs, "run")}`;
  return "Match tied";
}

/** True when this ball finished its over, or cut it short by ending the innings. */
export function endsOver(inn: InningsState, ball: Ball): boolean {
  return inn.done || (ball.legal && inn.legal % 6 === 0);
}

/** The next over a fan can still predict, or null once the match has no overs left to start. */
export function nextOver(state: MatchState): { innings: 1 | 2; over: number } | null {
  if (state.done) return null;
  const inn = currentInnings(state);
  const started = inn.overRuns.length;
  if (started < OVERS) return { innings: inn.innings, over: started + 1 };
  return inn.innings === 1 ? { innings: 2, over: 1 } : null;
}

/** Short label for a ball: "4", "W", "1wd", "•". */
export function ballLabel(ball: Ball): string {
  if (ball.wicket) return ball.runs ? `${ball.runs}W` : "W";
  const suffix = { wide: "wd", noball: "nb", bye: "b", legbye: "lb" };
  if (ball.extraType) return `${ball.runs}${suffix[ball.extraType]}`;
  return ball.runs === 0 ? "•" : String(ball.runs);
}
