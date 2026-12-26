import { applyBall, newMatchState, type MatchState } from "../shared/cricket";
import type { Ball, CommentarySource, MatchInfo, Team } from "../shared/types";
import type { Db } from "./db";
import { MATCH_ID } from "./security";

interface MatchRow {
  id: string; name: string; venue: string; home: Team; away: Team;
  is_loop: boolean; status: MatchInfo["status"]; game: number; seq: number;
}
interface BallRow { data: Ball; commentary: string; commentary_source: CommentarySource }

const toBall = (row: BallRow): Ball => ({ ...row.data, commentary: row.commentary, commentarySource: row.commentary_source });

/** In-memory copy of one match: every ball we keep, plus the state they add up to. The database is the source of truth. */
export class LiveMatch {
  balls: Ball[] = [];
  state: MatchState;

  constructor(readonly row: MatchRow, balls: Ball[], private keepGames: number) {
    this.state = newMatchState(row.home, row.away, row.game);
    for (const ball of balls) this.ingest(ball);
  }

  get latestSeq() {
    return this.balls.at(-1)?.seq ?? this.row.seq;
  }

  get info(): MatchInfo {
    const { id, name, venue, home, away, status, is_loop } = this.row;
    return { id, name, venue, home, away, status, loop: is_loop, game: this.state.game, latestSeq: this.latestSeq };
  }

  /** Balls are contiguous, so the position of a seq is simple arithmetic. */
  ballsSince(seq: number): Ball[] {
    if (!this.balls.length) return [];
    return this.balls.slice(Math.max(0, seq - this.balls[0].seq + 1));
  }

  currentGameBalls(): Ball[] {
    const start = this.balls.findIndex((b) => b.game === this.state.game);
    return start < 0 ? [] : this.balls.slice(start);
  }

  find(seq: number): Ball | undefined {
    return this.balls.length ? this.balls[seq - this.balls[0].seq] : undefined;
  }

  /** Adds the next ball. Returns false for one we already have. */
  ingest(ball: Ball): boolean {
    const last = this.balls.at(-1);
    if (last && ball.seq <= last.seq) return false;
    if (last && ball.seq !== last.seq + 1) throw new Error(`Ball ${ball.seq} arrived after ${last.seq}`);
    if (ball.game !== this.state.game) {
      this.state = newMatchState(this.row.home, this.row.away, ball.game);
      const oldest = ball.game - this.keepGames + 1;
      const cut = this.balls.findIndex((b) => b.game >= oldest);
      this.balls = cut < 0 ? [] : this.balls.slice(cut);
    }
    applyBall(this.state, ball);
    this.balls.push(ball);
    this.row.status = this.state.done && !this.row.is_loop ? "completed" : "live";
    return true;
  }
}

export class MatchStore {
  private matches = new Map<string, Promise<LiveMatch | null>>();

  constructor(private db: Db, private keepGames: number) {}

  get(id: string): Promise<LiveMatch | null> {
    if (!MATCH_ID.test(id)) return Promise.resolve(null);
    let match = this.matches.get(id);
    if (!match) {
      match = this.load(id);
      this.matches.set(id, match);
      // Do not remember unknown ids or failures.
      match.then((m) => m || this.matches.delete(id), () => this.matches.delete(id));
    }
    return match;
  }

  async list(): Promise<LiveMatch[]> {
    const rows = await this.db.query<{ id: string }>("SELECT id FROM matches ORDER BY is_loop DESC, id");
    return (await Promise.all(rows.map((r) => this.get(r.id)))).filter((m) => m !== null);
  }

  private async load(id: string): Promise<LiveMatch | null> {
    const [row] = await this.db.query<MatchRow>("SELECT id, name, venue, home, away, is_loop, status, game, seq FROM matches WHERE id = $1", [id]);
    if (!row) return null;
    const status = row.status;
    const match = new LiveMatch(row, await this.ballsAfter(id, 0), this.keepGames);
    match.row.status = status;
    return match;
  }

  ballsAfter = async (id: string, seq: number): Promise<Ball[]> =>
    (await this.db.query<BallRow>("SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq", [id, seq])).map(toBall);
}
