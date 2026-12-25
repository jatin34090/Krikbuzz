import { applyBall, newMatchState, type MatchState } from "../../shared/cricket";
import type { Ball, ChatMessage, InningsSummary, LeaderboardRow, MatchInfo, ServerMessage } from "../../shared/types";
import { api, ApiError } from "./api";

type Settled = Extract<ServerMessage, { type: "leaderboard" }>["settled"];

export interface Snapshot {
  phase: "loading" | "ready" | "error";
  error: string | null;
  connection: "live" | "connecting" | "offline";
  /** Showing the copy saved on this device, because the server has not answered yet. */
  saved: boolean;
  match: MatchInfo | null;
  state: MatchState | null;
  balls: Ball[];
  summaries: InningsSummary[];
  chat: ChatMessage[] | null;
  leaderboard: LeaderboardRow[] | null;
  settled: Settled | null;
  viewers: number;
}

type MatchDetail = MatchInfo & { startSeq: number; summaries: InningsSummary[] };

/** No message for this long during a live match means the connection is dead even if the browser has not noticed. */
const SILENCE_MS = 12_000;

/** Keeps one match in sync: load, stream, reconnect from the last seq, and save for offline. */
export class MatchClient {
  private snapshot: Snapshot = {
    phase: "loading", error: null, connection: "connecting", saved: false, match: null, state: null,
    balls: [], summaries: [], chat: null, leaderboard: null, settled: null, viewers: 0,
  };
  private listeners = new Set<() => void>();
  private ws: WebSocket | null = null;
  private lastSeq = 0;
  private attempts = 0;
  private lastMessage = 0;
  private retry: number | undefined;
  private notifyTimer: number | undefined;
  private watchdog: number | undefined;
  private saver: number | undefined;
  private stopped = true;

  constructor(readonly matchId: string) {}

  subscribe = (listener: () => void) => (this.listeners.add(listener), () => void this.listeners.delete(listener));
  get = () => this.snapshot;

  start() {
    this.stopped = false;
    window.addEventListener("online", this.wake);
    document.addEventListener("visibilitychange", this.wake);
    this.watchdog = window.setInterval(() => {
      if (this.ws && this.snapshot.match?.status === "live" && Date.now() - this.lastMessage > SILENCE_MS) this.drop();
    }, 3_000);
    this.saver = window.setInterval(this.save, 5_000);
    this.restore();
    void this.load();
  }

  stop() {
    this.stopped = true;
    this.save();
    window.removeEventListener("online", this.wake);
    document.removeEventListener("visibilitychange", this.wake);
    clearInterval(this.watchdog);
    clearInterval(this.saver);
    clearTimeout(this.retry);
    this.closeSocket();
  }

  reload = () => {
    this.closeSocket();
    clearTimeout(this.retry);
    this.update({ phase: this.snapshot.state ? "ready" : "loading", error: null, connection: "connecting" });
    void this.load();
  };

  private async load() {
    try {
      const { match } = await api<{ match: MatchDetail }>(`/matches/${this.matchId}`);
      const [{ balls }, { messages }, { leaderboard }] = await Promise.all([
        api<{ balls: Ball[] }>(`/matches/${this.matchId}/balls?since=${match.startSeq}`),
        api<{ messages: ChatMessage[] }>(`/matches/${this.matchId}/chat`),
        api<{ leaderboard: LeaderboardRow[] }>(`/matches/${this.matchId}/leaderboard`),
      ]);
      if (this.stopped) return;
      this.lastSeq = match.startSeq;
      this.update({ match, state: newMatchState(match.home, match.away, match.game), balls: [], summaries: match.summaries, chat: messages, leaderboard, saved: false, phase: "ready", error: null });
      balls.forEach((ball) => this.addBall(ball));
      this.connect();
    } catch (err) {
      if (this.stopped) return;
      if (err instanceof ApiError && err.status === 404) return this.update({ phase: "error", error: err.message, connection: "offline" });
      this.update({ connection: "offline", ...(this.snapshot.state ? {} : { phase: "error" as const, error: (err as Error).message }) });
      this.retryLater(() => void this.load());
    }
  }

  private connect() {
    this.closeSocket();
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${scheme}://${location.host}/ws?matchId=${encodeURIComponent(this.matchId)}&since=${this.lastSeq}`);
    this.ws = ws;
    this.lastMessage = Date.now();
    ws.onmessage = (event) => {
      this.lastMessage = Date.now();
      this.receive(JSON.parse(event.data));
    };
    ws.onclose = () => ws === this.ws && this.drop();
  }

  private closeSocket() {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  private drop() {
    this.closeSocket();
    if (this.stopped) return;
    this.update({ connection: "offline" });
    this.retryLater(() => this.connect());
  }

  /** Backs off with jitter, so a restarted server is not hit by every fan in the same instant. */
  private retryLater(action: () => void) {
    clearTimeout(this.retry);
    const delay = Math.min(8_000, 500 * 2 ** this.attempts++) * (0.5 + Math.random() / 2);
    this.retry = window.setTimeout(action, delay);
  }

  /** Back online, or the tab is visible again: do not wait for the back-off. */
  private wake = () => {
    if (this.ws || document.visibilityState === "hidden") return;
    clearTimeout(this.retry);
    this.attempts = 0;
    if (this.snapshot.saved || !this.snapshot.state) void this.load();
    else this.connect();
  };

  private receive(message: ServerMessage) {
    switch (message.type) {
      case "hello":
        this.attempts = 0;
        // The server knows fewer balls than we do, so its data was reset.
        if (message.latestSeq < this.lastSeq) return this.reload();
        return this.update({ connection: "live" });
      case "ball":
        return this.addBall(message);
      case "commentary":
        return this.update({ balls: this.snapshot.balls.map((b) => (b.seq === message.ballSeq ? { ...b, commentary: message.text, commentarySource: message.source } : b)) });
      case "chat":
        return this.addChat(message.message);
      case "leaderboard":
        return this.update({ leaderboard: message.leaderboard, settled: message.settled });
      case "summary":
        if (message.game !== this.snapshot.state?.game) return;
        return this.update({ summaries: [...this.snapshot.summaries.filter((s) => s.innings !== message.innings), message] });
      case "presence":
        return this.update({ viewers: message.viewers });
    }
  }

  addChat(message: ChatMessage) {
    const chat = this.snapshot.chat ?? [];
    if (!chat.some((m) => m.id === message.id)) this.update({ chat: [...chat, message].slice(-200) });
  }

  private addBall(ball: Ball) {
    if (ball.seq <= this.lastSeq) return;
    const match = this.snapshot.match!;
    let state = this.snapshot.state!;
    let { balls, summaries } = this.snapshot;
    if (ball.game !== state.game) {
      state = newMatchState(match.home, match.away, ball.game);
      balls = [];
      summaries = [];
    }
    try {
      applyBall(state, ball);
    } catch {
      // Away so long that the server no longer has the balls in between.
      return this.reload();
    }
    this.lastSeq = ball.seq;
    this.update({
      // applyBall changes the state in place; a new wrapper tells React about it.
      state: { ...state }, balls: [...balls, ball], summaries,
      match: { ...match, game: ball.game, latestSeq: ball.seq, status: state.done && !match.loop ? "completed" : "live" },
    });
  }

  private update(change: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    // A replay delivers many balls at once: draw them together.
    this.notifyTimer ??= window.setTimeout(() => {
      this.notifyTimer = undefined;
      this.listeners.forEach((l) => l());
    }, 0);
  }

  private get storageKey() {
    return `krikbuzz.match.${this.matchId}`;
  }

  private save = () => {
    const { match, balls, summaries, saved } = this.snapshot;
    if (!match || saved) return;
    try {
      localStorage.setItem(this.storageKey, JSON.stringify({ match, balls, summaries }));
    } catch {
      // Storage is full or blocked: offline reading is an extra, so carry on.
    }
  };

  private restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(this.storageKey) ?? "null");
      if (!saved) return;
      const state = newMatchState(saved.match.home, saved.match.away, saved.match.game);
      for (const ball of saved.balls) applyBall(state, ball);
      this.update({ ...saved, state, saved: true, phase: "ready" });
    } catch {
      localStorage.removeItem(this.storageKey);
    }
  }
}
