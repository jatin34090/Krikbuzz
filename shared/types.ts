export const BUCKETS = ["0-5", "6-10", "11+"] as const;
export type Bucket = (typeof BUCKETS)[number];

export type ExtraType = "wide" | "noball" | "bye" | "legbye";
export type WicketKind = "bowled" | "caught" | "lbw" | "stumped" | "runout";

export interface Team {
  code: string;
  name: string;
  /** Batting order. The last six can bowl. */
  players: string[];
}

export interface Wicket {
  kind: WicketKind;
  out: string;
  fielder: string | null;
}

export type CommentarySource = "ai" | "ai-reused" | "auto";

/** One delivery. The whole match can be rebuilt from an ordered list of these. */
export interface Ball {
  matchId: string;
  seq: number;
  /** Which play-through of the match this is. The demo loops, so it goes up forever. */
  game: number;
  innings: 1 | 2;
  /** 1-based: the first over of an innings is over 1. */
  over: number;
  /** Which legal ball of the over (1-6) this delivery is, or was trying to be. */
  ball: number;
  batting: string;
  bowling: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;
  extraType: ExtraType | null;
  extraRuns: number;
  /** runsBat + extraRuns */
  runs: number;
  /** Wides and no-balls are not legal and do not count towards the over. */
  legal: boolean;
  freeHit: boolean;
  wicket: Wicket | null;
  length: string;
  shot: string;
  zone: string;
  /** Innings score after this ball. */
  score: { runs: number; wickets: number; overs: string };
  target: number | null;
  commentary: string;
  commentarySource: CommentarySource;
  at: string;
}

export interface MatchInfo {
  id: string;
  name: string;
  venue: string;
  home: Team;
  away: Team;
  status: "upcoming" | "live" | "completed";
  loop: boolean;
  game: number;
  latestSeq: number;
}

export interface ChatMessage {
  id: number;
  userId: string;
  name: string;
  text: string;
  at: string;
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  name: string;
  points: number;
  correct: number;
  predictions: number;
}

export interface Prediction {
  game: number;
  innings: number;
  over: number;
  bucket: Bucket;
  status: "pending" | "scored" | "void";
  runs: number | null;
  points: number;
}

export interface InningsSummary {
  game: number;
  innings: number;
  headline: string;
  highlights: string[];
  source: "ai" | "auto";
}

export type ServerMessage =
  | { type: "hello"; matchId: string; latestSeq: number }
  | ({ type: "ball" } & Ball)
  | { type: "commentary"; ballSeq: number; text: string; source: CommentarySource }
  | { type: "chat"; message: ChatMessage }
  | { type: "leaderboard"; leaderboard: LeaderboardRow[]; settled: { game: number; innings: number; over: number; runs: number; bucket: Bucket } }
  | ({ type: "summary" } & InningsSummary)
  | { type: "presence"; viewers: number };
