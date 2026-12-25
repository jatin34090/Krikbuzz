import type { Ball, CommentarySource, Team } from "../../shared/types";
import type { Db } from "../db";
import type { Llm } from "./llm";
import { onlyUses } from "./numbers";

const surname = (name: string) => name.split(" ").at(-1)!;

/** Everything the model is told about a ball. It never sees the score, so it has no total to get wrong. */
export function ballFacts(ball: Ball) {
  return {
    seq: ball.seq,
    bowler: surname(ball.bowler),
    batter: surname(ball.striker),
    result: outcomeText(ball),
    runs: ball.runs,
    delivery: ball.length,
    shot: ball.shot,
    area: ball.zone,
    ...(ball.wicket ? { out: surname(ball.wicket.out), how: ball.wicket.kind, fielder: ball.wicket.fielder && surname(ball.wicket.fielder) } : {}),
  };
}

function outcomeText(ball: Ball): string {
  if (ball.wicket) return `WICKET, ${ball.wicket.kind}`;
  if (ball.extraType) return `${ball.extraType}, ${ball.runs} run(s) to the total`;
  if (ball.runs === 0) return "no run";
  if (ball.runs === 4) return "FOUR";
  if (ball.runs === 6) return "SIX";
  return `${ball.runs} run(s)`;
}

/** Hand-written fallback. True by construction, because every word comes from the ball. */
export function autoLine(ball: Ball): string {
  const b = surname(ball.bowler);
  const s = surname(ball.striker);
  const w = ball.wicket;
  const choose = (...lines: string[]) => lines[ball.seq % lines.length];
  if (w) {
    const out = surname(w.out);
    const f = w.fielder ? surname(w.fielder) : "";
    switch (w.kind) {
      case "bowled": return choose(`Bowled him! ${b} goes ${ball.length} and beats ${out} all ends up.`, `Timber! ${out} misses, ${b} hits.`);
      case "lbw": return choose(`Trapped in front! ${b} pins ${out} on the pads and the finger goes up.`, `Big appeal, given! ${out} is lbw to ${b}.`);
      case "caught": return w.fielder === ball.bowler
        ? `Caught and bowled! ${b} takes a sharp return catch to remove ${out}.`
        : choose(`Up in the air and taken! ${out} goes for the ${ball.shot}, and ${f} holds on.`, `Gone! ${out} finds ${f}, and ${b} has his wicket.`);
      case "stumped": return `Stumped! ${out} charges at ${b}, misses, and ${f} does the rest.`;
      case "runout": return `Run out! ${f} is quick to the ball and ${out} is short of the crease.`;
    }
  }
  switch (ball.extraType) {
    case "wide": return ball.runs > 1 ? `Wide from ${b}, and they pick up extras: ${ball.runs} added.` : `${b} strays ${ball.zone}. Wide called.`;
    case "noball": return `No-ball from ${b}! ${ball.runs} to the total, and a free hit to come.`;
    case "bye": return `Past everyone! ${ball.runs === 1 ? "A bye" : `${ball.runs} byes`} added.`;
    case "legbye": return `Off the pads of ${s} and away. ${ball.runs === 1 ? "A leg bye" : `${ball.runs} leg byes`}.`;
  }
  switch (ball.runs) {
    case 0: return choose(`${b} to ${s}, no run.`, `Dot ball. ${b} keeps ${s} quiet.`, `${s} can't get ${b} away.`);
    case 4: return choose(`FOUR! ${s} finds the rope at ${ball.zone} with the ${ball.shot}.`, `FOUR! Lovely ${ball.shot} from ${s}.`);
    case 6: return choose(`SIX! ${s} launches ${b} over ${ball.zone}.`, `SIX! Huge ${ball.shot} from ${s}.`);
    case 1: return choose(`${s} works it towards ${ball.zone} for a single.`, `A ${ball.shot} from ${s}, and they take one.`);
    default: return `${s} plays the ${ball.shot} towards ${ball.zone}, and they run ${ball.runs}.`;
  }
}

/** Rejects a line that claims anything the ball does not say. */
export function isFaithful(text: string, ball: Ball, squads: string[]): boolean {
  if (text.length < 8 || text.length > 180) return false;
  if (!onlyUses(text, [ball.runs, ball.runsBat, ball.extraRuns])) return false;
  const claims = (pattern: RegExp) => pattern.test(text);
  // The model sees one ball at a time, so it cannot know about any other.
  if (claims(/\b(again|another|once more|back-to-back|consecutive|in a row)\b/i)) return false;
  if (!ball.wicket && claims(/\b(wicket|dismissed|stumped|run out|lbw|is out|caught|bowled him|clean bowled|departs|timber)\b/i)) return false;
  if (ball.runsBat !== 4 && ball.runsBat !== 6 && claims(/\bboundary\b/i)) return false;
  if (ball.runsBat !== 6 && claims(/\b(maximum|into the stands)\b/i)) return false;
  // The simulator has no full tosses, and models confuse them with full balls.
  if (claims(/\bfull toss\b/i)) return false;
  if (ball.runs !== 1 && claims(/\bsingle\b/i)) return false;
  const present = new Set([ball.striker, ball.nonStriker, ball.bowler, ball.wicket?.fielder].filter(Boolean).map((n) => surname(n!)));
  return squads.map(surname).every((name) => present.has(name) || !new RegExp(`\\b${name}\\b`, "i").test(text));
}

/** Two balls with the same signature can truthfully share a line. */
export function signature(ball: Ball): string {
  const w = ball.wicket;
  const result = w ? `W-${w.kind}${w.fielder === ball.bowler ? "-bowler" : ""}${w.out === ball.striker ? "" : "-nonstriker"}` : `${ball.extraType ?? "bat"}-${ball.runsBat}-${ball.extraRuns}`;
  return [result, ball.length, ball.shot, ball.zone].join("|");
}

/** Swaps names for placeholders. Returns null for a line that only makes sense on the ball it was written for. */
export function toTemplate(text: string, ball: Ball): string | null {
  if (/\b(again|another|back-to-back|free hit|over|target|chase|hat-trick|consecutive|this time)\b/i.test(text) || /[{}]/.test(text)) return null;
  if (new RegExp(`\\b${surname(ball.nonStriker)}\\b`, "i").test(text) && ball.wicket?.out !== ball.nonStriker) return null;
  const roles: [string, string | null | undefined][] = [["out", ball.wicket?.out], ["bowler", ball.bowler], ["batter", ball.striker], ["fielder", ball.wicket?.fielder]];
  let template = text;
  for (const [role, name] of roles) {
    if (name) template = template.replaceAll(name, `{${role}}`).replace(new RegExp(`\\b${surname(name)}\\b`, "g"), `{${role}}`);
  }
  return template;
}

export function fillTemplate(template: string, ball: Ball): string {
  const names: Record<string, string | null | undefined> = { out: ball.wicket?.out, bowler: ball.bowler, batter: ball.striker, fielder: ball.wicket?.fielder };
  return template.replace(/\{(\w+)\}/g, (_, role) => (names[role] ? surname(names[role]!) : ""));
}

const SYSTEM = `You are a TV cricket commentator with energy and wit. For each ball in the JSON array, write one line of commentary of 8 to 20 words.
Style: talk like a person watching, in the present tense. Be dramatic for wickets and sixes, dry or wry for dot balls. Vary how lines open. Do not list the facts in order, and avoid scorer's phrases like "delivers full" or "for one run".
Good: "Short from Rao, and Mehta is on it in a flash! Pulled away for four."
Good: "Nothing doing there. Rao hits a good length and Mehta blocks it."
Good: "Oh, he's picked out the fielder! Mehta pulls, Khan holds on, and Rao is thrilled."
Rules:
- Every ball stands alone. Never write "again" or "another".
- On a wide the batter plays no shot. "missed" means bat did not meet ball.
- Use only the facts given for that ball. Use surnames exactly as given.
- Never mention a score, total, over, milestone, statistic, or anything about earlier or later balls.
- The only number you may use is that ball's runs.
Reply with JSON: {"lines":[{"seq":<seq>,"text":"<line>"}]}`;

/** Lines per signature. With this many, a live request would add little. */
const ENOUGH_LINES = 3;

interface Options {
  dailyRequests: number;
  gapMs: number;
  isWatched(matchId: string): boolean;
  onLine(ball: Ball): void;
}

export class Commentary {
  private pool = new Map<string, string[]>();
  private queues = new Map<string, { balls: Ball[]; squads: string[]; busy: boolean; last: number; timer?: NodeJS.Timeout }>();
  private spent = { day: "", count: 0 };

  constructor(private db: Db, private llm: Llm, private options: Options) {}

  async load() {
    for (const { signature, template } of await this.db.query("SELECT signature, template FROM commentary_lines")) this.remember(signature, template);
  }

  private remember(key: string, template: string) {
    const lines = this.pool.get(key) ?? [];
    if (!lines.includes(template)) this.pool.set(key, [...lines, template]);
  }

  /** Instant: an AI line written earlier for an identical kind of ball, or the hand-written one. */
  firstLine = (ball: Ball): { text: string; source: CommentarySource } => {
    const lines = this.pool.get(signature(ball));
    if (lines) return { text: fillTemplate(lines[ball.seq % lines.length], ball), source: "ai-reused" };
    return { text: autoLine(ball), source: "auto" };
  };

  /** Queues a ball for a live AI line. Returns at once; the ball has already gone out. */
  enqueue(ball: Ball, home: Team, away: Team) {
    if (this.llm.status === "off" || !this.options.isWatched(ball.matchId)) return;
    if ((this.pool.get(signature(ball))?.length ?? 0) >= ENOUGH_LINES) return;
    let queue = this.queues.get(ball.matchId);
    if (!queue) this.queues.set(ball.matchId, (queue = { balls: [], squads: [...home.players, ...away.players], busy: false, last: 0 }));
    queue.balls.push(ball);
    if (queue.balls.length > 12) queue.balls.shift();
    this.schedule(ball.matchId, ball.wicket !== null);
  }

  private schedule(matchId: string, urgent: boolean) {
    const queue = this.queues.get(matchId)!;
    if (queue.busy || (queue.timer && !urgent)) return;
    clearTimeout(queue.timer);
    const wait = urgent ? 0 : Math.max(0, queue.last + this.options.gapMs - Date.now());
    queue.timer = setTimeout(() => void this.flush(matchId).catch((err) => console.error("[commentary]", err.message)), wait);
  }

  private async flush(matchId: string) {
    const queue = this.queues.get(matchId)!;
    queue.timer = undefined;
    const day = new Date().toISOString().slice(0, 10);
    if (this.spent.day !== day) this.spent = { day, count: 0 };
    const balls = queue.balls.splice(0);
    if (!balls.length || this.spent.count >= this.options.dailyRequests || this.llm.status !== "ready") return;

    this.spent.count += 1;
    queue.busy = true;
    queue.last = Date.now();
    try {
      const reply = (await this.llm.json({ system: SYSTEM, user: JSON.stringify(balls.map(ballFacts)), maxTokens: 400 + balls.length * 60, timeoutMs: 16_000, preferQuality: true })) as any;
      for (const line of Array.isArray(reply?.lines) ? reply.lines : []) {
        const ball = balls.find((b) => b.seq === line?.seq);
        const text = typeof line?.text === "string" ? line.text.trim() : "";
        if (ball && isFaithful(text, ball, queue.squads)) await this.save(ball, text);
      }
    } finally {
      queue.busy = false;
      if (queue.balls.length) this.schedule(matchId, false);
    }
  }

  private async save(ball: Ball, text: string) {
    ball.commentary = text;
    ball.commentarySource = "ai";
    this.options.onLine(ball);
    await this.db.query("UPDATE balls SET commentary = $3, commentary_source = 'ai' WHERE match_id = $1 AND seq = $2", [ball.matchId, ball.seq, text]);
    const template = toTemplate(text, ball);
    if (!template) return;
    this.remember(signature(ball), template);
    await this.db.query("INSERT INTO commentary_lines (signature, template) VALUES ($1, $2) ON CONFLICT DO NOTHING", [signature(ball), template]);
  }

  close() {
    for (const queue of this.queues.values()) clearTimeout(queue.timer);
  }
}
