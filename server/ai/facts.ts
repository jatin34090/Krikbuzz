import { currentInnings, formatOvers, OVERS, runRate, type BatterLine, type BowlerLine, type InningsState } from "../../shared/cricket";
import type { Ball } from "../../shared/types";
import type { LiveMatch } from "../matches";

/**
 * The questions the app can answer. Each one computes its answer from stored balls and writes the
 * sentence itself, so no number in a reply ever comes from a model.
 */
export const TOOLS = {
  score: "current score, or the score of one innings or team",
  top_scorer: "who has scored the most runs",
  best_bowler: "who has the most wickets or the best bowling figures",
  player: "how one named player has done with bat and ball (needs player)",
  at_crease: "who is batting right now",
  current_bowler: "who is bowling right now",
  run_rate: "current run rate",
  chase: "target, runs needed, balls left, required run rate",
  extras: "extras: wides, no-balls, byes, leg byes",
  boundaries: "how many fours and sixes, for the match or one named player",
  most_sixes: "who has hit the most sixes",
  over: "runs in one numbered over (needs over)",
  last_over: "what happened in the over in progress or the latest over",
  best_over: "the most expensive or highest-scoring over",
  last_wicket: "the latest wicket",
  wickets: "all wickets that have fallen, and when",
  partnership: "the current partnership",
  economy: "which bowler is the most economical",
  overs_left: "overs or balls remaining in the innings",
  result: "who won, or who is ahead at this point",
} as const;
export type Tool = keyof typeof TOOLS;

export interface Query {
  tool: Tool;
  player?: string;
  team?: string;
  innings?: 1 | 2;
  over?: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const sixCount = (n: number) => `${n} ${n === 1 ? "six" : "sixes"}`;
const list = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const batting = (b: BatterLine) => `${b.runs}${b.howOut ? "" : " not out"} off ${plural(b.balls, "ball")}`;
const bowling = (b: BowlerLine) => `${b.wickets}/${b.runs} in ${formatOvers(b.legal)} overs`;
const scoreOf = (i: InningsState) => `${i.batting.name} ${i.done ? "made" : "are"} ${i.runs}/${i.wickets} ${i.done ? "in" : "after"} ${formatOvers(i.legal)} overs`;

/** Returns null when the match data does not hold the answer. */
export function answerQuery(match: LiveMatch, q: Query): string | null {
  const { state } = match;
  const now = currentInnings(state);
  const balls = match.currentGameBalls();
  if (!balls.length) return "The match has not started yet, so there is nothing to report.";

  // Innings the question is about: a named one, a named team's, or every innings so far.
  const scope = state.innings.filter((i) => (!q.innings || i.innings === q.innings) && (!q.team || i.batting.code === q.team));
  const bowlScope = state.innings.filter((i) => (!q.innings || i.innings === q.innings) && (!q.team || i.bowling.code === q.team));
  const one = q.innings || q.team ? scope[0] : now;
  const notYet = "That innings has not started yet.";

  switch (q.tool) {
    case "score":
      if (q.innings || q.team) return scope.length ? `${scope.map(scoreOf).join(". ")}.` : notYet;
      return `${state.innings.map(scoreOf).join(". ")}.${state.result ? ` ${state.result}.` : ""}`;

    case "top_scorer": {
      const all = scope.flatMap((i) => i.batters.map((b) => ({ b, team: i.batting.name })));
      if (!all.length) return notYet;
      const most = Math.max(...all.map(({ b }) => b.runs));
      if (most === 0) return "Nobody has scored a run off the bat yet.";
      const top = all.filter(({ b }) => b.runs === most);
      return `${list(top.map(({ b, team }) => `${b.name} (${team})`))} ${top.length > 1 ? "are level as top scorers" : "is the top scorer"} with ${list(top.map(({ b }) => batting(b)))}.`;
    }

    case "best_bowler": {
      const all = bowlScope.flatMap((i) => i.bowlers.map((b) => ({ b, team: i.bowling.name })));
      if (!all.length) return notYet;
      all.sort((x, y) => y.b.wickets - x.b.wickets || x.b.runs - y.b.runs);
      if (all[0].b.wickets === 0) return "No bowler has taken a wicket yet.";
      const { b, team } = all[0];
      return `${b.name} (${team}) has the best figures: ${bowling(b)}.`;
    }

    case "economy": {
      const all = bowlScope.flatMap((i) => i.bowlers).filter((b) => b.legal >= 6);
      if (!all.length) return "No bowler has finished an over yet.";
      const best = all.reduce((a, b) => (runRate(b.runs, b.legal) < runRate(a.runs, a.legal) ? b : a));
      return `${best.name} is the most economical bowler so far, going at ${runRate(best.runs, best.legal).toFixed(2)} an over (${bowling(best)}).`;
    }

    case "player": {
      if (!q.player) return null;
      const parts: string[] = [];
      for (const i of state.innings) {
        const bat = i.batters.find((b) => b.name === q.player);
        if (bat) parts.push(`has ${batting(bat)}, with ${plural(bat.fours, "four")} and ${sixCount(bat.sixes)}${bat.howOut ? ` (${bat.howOut})` : ""}`);
        const bowl = i.bowlers.find((b) => b.name === q.player);
        if (bowl) parts.push(`has bowled ${formatOvers(bowl.legal)} overs for ${plural(bowl.runs, "run")} and ${plural(bowl.wickets, "wicket")}`);
      }
      return parts.length ? `${q.player} ${parts.join(", and ")}.` : `${q.player} has not batted or bowled in this match yet.`;
    }

    case "at_crease": {
      if (state.done) return `The match is over. ${state.result}.`;
      const [s, n] = [now.striker, now.nonStriker].map((name) => now.batters.find((b) => b.name === name)!);
      return `${s.name} is on strike with ${batting(s)}, and ${n.name} is at the other end with ${batting(n)}.`;
    }

    case "current_bowler": {
      const last = balls.at(-1)!;
      const line = state.innings[last.innings - 1].bowlers.find((b) => b.name === last.bowler)!;
      return `${last.bowler} bowled the latest ball. Figures: ${bowling(line)}.`;
    }

    case "run_rate":
      if (!one) return notYet;
      return one.legal ? `${one.batting.name} are scoring at ${runRate(one.runs, one.legal).toFixed(2)} an over (${one.runs} runs in ${formatOvers(one.legal)} overs).` : "No legal ball has been bowled in this innings yet.";

    case "chase": {
      if (state.done) return `The match is over. ${state.result}.`;
      if (now.target === null) return `There is no target yet: ${now.batting.name} are still batting first, on ${now.runs}/${now.wickets}.`;
      const need = now.target - now.runs;
      const left = OVERS * 6 - now.legal;
      return `${now.batting.name} need ${plural(need, "run")} from ${plural(left, "ball")} to reach the target of ${now.target}. The required rate is ${runRate(need, left).toFixed(2)} an over.`;
    }

    case "extras": {
      if (!scope.length) return notYet;
      return scope.map((i) => {
        const { wide, noball, bye, legbye } = i.extras;
        return `${i.batting.name} have ${plural(wide + noball + bye + legbye, "extra")}: ${wide} from wides, ${noball} from no-balls, ${bye} from byes and ${legbye} from leg byes.`;
      }).join(" ");
    }

    case "boundaries": {
      const all = scope.flatMap((i) => i.batters).filter((b) => !q.player || b.name === q.player);
      if (!all.length) return q.player ? `${q.player} has not batted in this match yet.` : notYet;
      const fours = all.reduce((n, b) => n + b.fours, 0);
      const sixes = all.reduce((n, b) => n + b.sixes, 0);
      const who = q.player ? `${q.player} has hit` : q.team || q.innings ? `${scope[0].batting.name} have hit` : "There have been";
      return `${who} ${plural(fours, "four")} and ${sixCount(sixes)}${q.player || q.team || q.innings ? "" : " in the match"}.`;
    }

    case "most_sixes": {
      const all = scope.flatMap((i) => i.batters);
      const most = Math.max(0, ...all.map((b) => b.sixes));
      if (!most) return "Nobody has hit a six yet.";
      const names = all.filter((b) => b.sixes === most).map((b) => b.name);
      return `${list(names)} ${names.length > 1 ? "have each" : "has"} hit ${sixCount(most)}, the most so far.`;
    }

    case "over": {
      if (!q.over || q.over > OVERS) return null;
      if (!one) return notYet;
      const runs = one.overRuns[q.over - 1];
      if (runs === undefined) return `Over ${q.over} of the ${one.batting.name} innings has not been bowled yet.`;
      return `Over ${q.over} of the ${one.batting.name} innings: ${describeOver(balls, one.innings, q.over)}.`;
    }

    case "last_over": {
      const last = balls.at(-1)!;
      return `Over ${last.over} of the ${state.innings[last.innings - 1].batting.name} innings: ${describeOver(balls, last.innings, last.over)}.`;
    }

    case "best_over": {
      const overs = scope.flatMap((i) => i.overRuns.map((runs, n) => ({ runs, over: n + 1, i })));
      if (!overs.length) return notYet;
      const best = overs.reduce((a, b) => (b.runs > a.runs ? b : a));
      const bowler = balls.find((b) => b.innings === best.i.innings && b.over === best.over)!.bowler;
      return `The most expensive over so far went for ${plural(best.runs, "run")}: over ${best.over} of the ${best.i.batting.name} innings, bowled by ${bowler}.`;
    }

    case "last_wicket": {
      const i = [...(q.innings || q.team ? scope : state.innings)].reverse().find((x) => x.fow.length);
      const w = i?.fow.at(-1);
      return w ? `The latest wicket was ${w.out}, ${w.howOut}, with ${i!.batting.name} on ${w.runs}/${w.wicket} after ${w.overs} overs.` : "No wicket has fallen yet.";
    }

    case "wickets":
      if (!one) return notYet;
      return one.fow.length
        ? `${one.batting.name} have lost ${plural(one.wickets, "wicket")}: ${one.fow.map((w) => `${w.out} at ${w.runs}/${w.wicket} (${w.overs} overs)`).join(", ")}.`
        : `${one.batting.name} have not lost a wicket.`;

    case "partnership":
      if (state.done) return `The match is over. ${state.result}.`;
      return `${now.striker} and ${now.nonStriker} have added ${plural(now.partnership.runs, "run")} off ${plural(now.partnership.balls, "ball")} together.`;

    case "overs_left": {
      if (state.done) return `The match is over. ${state.result}.`;
      const left = OVERS * 6 - now.legal;
      return `${plural(left, "ball")} left in the ${now.batting.name} innings (${formatOvers(left)} overs).`;
    }

    case "result": {
      if (state.done) return `${state.result}.`;
      const [first] = state.innings;
      if (now.innings === 1) return `Nobody has won yet. ${scoreOf(now)}, batting first.`;
      return `Nobody has won yet. ${now.batting.name} are ${now.runs}/${now.wickets} after ${formatOvers(now.legal)} overs, chasing ${first.runs + 1}.`;
    }
  }
}

function describeOver(balls: Ball[], innings: number, over: number): string {
  const inOver = balls.filter((b) => b.innings === innings && b.over === over);
  const runs = inOver.reduce((n, b) => n + b.runs, 0);
  const wickets = inOver.filter((b) => b.wicket).length;
  return `${plural(runs, "run")} and ${plural(wickets, "wicket")} from ${plural(inOver.length, "ball")} bowled by ${inOver[0].bowler}`;
}
