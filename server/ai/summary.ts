import { z } from "zod";
import { formatOvers, runRate, type InningsState } from "../../shared/cricket";
import type { InningsSummary } from "../../shared/types";
import type { Llm } from "./llm";
import { numbersIn, onlyUses } from "./numbers";

/** Facts worth a highlight, best first. Each sentence is true as it stands and doubles as the fallback. */
export function inningsFacts(inn: InningsState): string[] {
  const top = [...inn.batters].sort((a, b) => b.runs - a.runs);
  const bowl = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const big = Math.max(...inn.overRuns);
  const sixes = inn.batters.reduce((n, b) => n + b.sixes, 0);
  const fours = inn.batters.reduce((n, b) => n + b.fours, 0);
  return [
    `${top[0].name} top scored for ${inn.batting.name} with ${top[0].runs} off ${top[0].balls} balls.`,
    `${bowl.name} was the pick of the ${inn.bowling.name} bowlers with ${bowl.wickets}/${bowl.runs}.`,
    `Over ${inn.overRuns.indexOf(big) + 1} was the most productive, bringing ${big} runs.`,
    `${inn.batting.name} hit ${fours} fours and ${sixes} sixes.`,
    `${top[1].name} supported with ${top[1].runs} off ${top[1].balls} balls.`,
  ];
}

const reply = z.object({
  headline: z.string().trim().min(5).max(140),
  highlights: z.array(z.object({ fact: z.number().int(), text: z.string().trim().min(5).max(180) })).length(3),
});

const SYSTEM = `You write a short summary of one cricket innings from numbered facts.
Write a punchy headline from fact 0, then exactly 3 highlights, each from one different fact out of facts 1 and up. Use your own lively wording rather than copying the fact.
Use only the names and numbers in the fact you are writing about. Add no other statistic, name or event.
Reply with JSON: {"headline":"...","highlights":[{"fact":1,"text":"..."}]}`;

export async function summarise(llm: Llm, game: number, inn: InningsState): Promise<InningsSummary> {
  const total = `${inn.batting.name} finished on ${inn.runs}/${inn.wickets} in ${formatOvers(inn.legal)} overs, at ${runRate(inn.runs, inn.legal).toFixed(2)} an over.`;
  const facts = [total, ...inningsFacts(inn)];
  const fallback: InningsSummary = { game, innings: inn.innings, headline: total, highlights: facts.slice(1, 4), source: "auto" };

  const parsed = reply.safeParse(await llm.json({
    system: SYSTEM, user: JSON.stringify(facts.map((text, n) => ({ n, text }))), maxTokens: 700, timeoutMs: 20_000, preferQuality: true,
  }));
  if (!parsed.success) return fallback;

  // Each sentence is checked against its own fact, so a right number cannot be pinned on the wrong player.
  const names = [...inn.batting.players, ...inn.bowling.players].map((n) => n.split(" ").at(-1)!);
  const faithful = (text: string, fact: string | undefined) =>
    fact !== undefined && onlyUses(text, numbersIn(fact)) && names.every((n) => !text.includes(n) || fact.includes(n));
  const { headline, highlights } = parsed.data;
  const used = new Set(highlights.map((h) => h.fact));
  if (!faithful(headline, total) || used.size !== 3 || used.has(0) || !highlights.every((h) => faithful(h.text, facts[h.fact]))) return fallback;
  return { game, innings: inn.innings, headline, highlights: highlights.map((h) => h.text), source: "ai" };
}
