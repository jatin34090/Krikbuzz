// Checks a running server the way the brief does: many fans, every ball to each within 1 s, and replay on reconnect.
//   npm run load -- https://your-app.example.com 50 30
import { WebSocket } from "ws";

const [base = "http://localhost:4000", clients = "50", seconds = "30"] = process.argv.slice(2);
const wsBase = base.replace(/^http/, "ws").replace(/\/$/, "");

interface Fan { at: Map<number, number>; seqs: number[]; sent: Map<number, number>; ws: WebSocket }

function join(since?: number): Fan {
  const fan: Fan = { at: new Map(), sent: new Map(), seqs: [], ws: new WebSocket(`${wsBase}/ws?matchId=demo${since === undefined ? "" : `&since=${since}`}`) };
  fan.ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type !== "ball") return;
    fan.at.set(m.seq, Date.now());
    fan.sent.set(m.seq, Date.parse(m.at));
    fan.seqs.push(m.seq);
  });
  fan.ws.on("error", (err) => console.error("socket error:", err.message));
  return fan;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const unbroken = (seqs: number[]) => seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1);

const fans = Array.from({ length: Number(clients) }, () => join());
await sleep(3000);
const dropped = fans[0];
dropped.ws.close();
const last = dropped.seqs.at(-1) ?? 0;
await sleep(Number(seconds) * 1000);
const back = join(last);
await sleep(4000);

const watching = fans.slice(1);
const start = Math.max(...watching.map((f) => f.seqs[0] ?? Infinity));
const end = Math.min(...watching.map((f) => f.seqs.at(-1) ?? -Infinity));
const age: number[] = [];
const spread: number[] = [];
for (let seq = start; seq <= end; seq++) {
  const times = watching.map((f) => f.at.get(seq) ?? Infinity);
  spread.push(Math.max(...times) - Math.min(...times));
  age.push(...times.map((t, i) => t - watching[i].sent.get(seq)!));
}
age.sort((a, b) => a - b);
const pct = (p: number) => age[Math.min(age.length - 1, Math.floor(age.length * p))];
const complete = watching.every((f) => unbroken(f.seqs) && f.seqs.length > 0);
const replayed = back.seqs[0] === last + 1 && unbroken(back.seqs);
const balls = Math.max(0, end - start + 1);

console.log(`${watching.length} fans, ${balls} balls each, every ball delivered in order: ${complete}`);
console.log(`bowled to received: median ${pct(0.5)} ms, p99 ${pct(0.99)} ms, worst ${age.at(-1)} ms (needs this clock and the server's to agree)`);
console.log(`first fan to last fan, worst ball: ${Math.max(...spread)} ms`);
console.log(`reconnect from seq ${last}: ${replayed ? `got ${back.seqs.length} balls with none missing` : "FAILED"}`);
[...fans, back].forEach((f) => f.ws.close());
const ok = complete && replayed && balls > 0 && Math.max(...spread) < 1000;
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
