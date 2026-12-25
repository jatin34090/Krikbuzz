import { useCallback, useEffect, useState } from "react";
import { currentInnings, nextOver } from "../../shared/cricket";
import { BUCKETS, type Bucket, type Prediction } from "../../shared/types";
import { api, ApiError, useSession } from "./api";
import type { Snapshot } from "./match-client";
import { Empty, runsText } from "./ui";

export function Predict({ snapshot, onLogin }: { snapshot: Snapshot; onLogin(): void }) {
  const session = useSession();
  const match = snapshot.match!;
  const state = snapshot.state!;
  const [mine, setMine] = useState<Prediction[] | null>(null);
  const [busy, setBusy] = useState<Bucket | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!session) return setMine(null);
    try {
      setMine((await api<{ predictions: Prediction[] }>(`/matches/${match.id}/predictions`)).predictions);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [match.id, session]);
  // "settled" changes whenever an over has been scored.
  useEffect(() => void load(), [load, snapshot.settled]);

  const next = nextOver(state);
  const inn = currentInnings(state);
  const ballsLeft = inn.legal === 0 || inn.legal % 6 === 0 ? 0 : 6 - (inn.legal % 6);
  const chosen = next && mine?.find((p) => p.game === state.game && p.innings === next.innings && p.over === next.over);
  const batting = next && (next.innings === inn.innings ? inn.batting.name : inn.bowling.name);

  async function predict(bucket: Bucket) {
    if (!session) return onLogin();
    if (!next) return;
    setBusy(bucket);
    setError("");
    try {
      const { prediction } = await api<{ prediction: Prediction }>(`/matches/${match.id}/predictions`, { body: { ...next, bucket } });
      setMine((list) => [prediction, ...(list ?? [])]);
    } catch (err) {
      setError((err as Error).message);
      if (err instanceof ApiError && err.code === "already_predicted") void load();
    } finally {
      setBusy(null);
    }
  }

  const board = snapshot.leaderboard;
  return (
    <div className="predict">
      {next ? (
        <section aria-labelledby="next-over">
          <h3 id="next-over">How many runs in over {next.over}?</h3>
          <p className="note">
            {batting} batting. {ballsLeft ? `Locks in ${ballsLeft} ball${ballsLeft === 1 ? "" : "s"}.` : "Locks when the first ball is bowled."}
          </p>
          <div className="buckets" role="group" aria-label={`Runs in over ${next.over}`}>
            {BUCKETS.map((bucket) => (
              <button key={bucket} aria-pressed={chosen?.bucket === bucket} disabled={Boolean(chosen) || busy !== null} onClick={() => predict(bucket)}>
                {bucket.replace("-", "–")}
              </button>
            ))}
          </div>
          <p className="note" role="status">
            {chosen ? `You picked ${chosen.bucket}. 10 points if it's right, 3 if it's one away.` : session ? "10 points for the right range, 3 for the one next to it." : "Log in to make your prediction."}
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      ) : (
        <Empty title="No overs left to predict">{match.loop ? "The next match starts in a moment." : "This match has finished."}</Empty>
      )}

      {session && mine && mine.length > 0 && (
        <section aria-labelledby="my-picks">
          <h3 id="my-picks">Your predictions</h3>
          <ul className="picks">
            {mine.slice(0, 6).map((p) => (
              <li key={`${p.game}-${p.innings}-${p.over}`}>
                <span>Innings {p.innings}, over {p.over}</span>
                <span>Picked {p.bucket}</span>
                <span className="points">{p.status === "pending" ? "Waiting" : p.status === "void" ? "Not bowled" : `${runsText(p.runs ?? 0)}, +${p.points}`}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="leaderboard">
        <h3 id="leaderboard">Leaderboard</h3>
        {board === null ? <p className="note">Loading the leaderboard…</p> : board.length === 0 ? (
          <Empty title="Nobody has predicted yet">Pick a range above and take the top spot.</Empty>
        ) : (
          <table>
            <thead><tr><th scope="col">Fan</th><th scope="col">Spot on</th><th scope="col">Points</th></tr></thead>
            <tbody>
              {board.slice(0, 20).map((row) => (
                <tr key={row.userId} className={row.userId === session?.user.id ? "me" : undefined}>
                  <th scope="row"><span className="rank">{row.rank}</span>{row.name}{row.userId === session?.user.id && " (you)"}</th>
                  <td>{row.correct} of {row.predictions}</td><td><b>{row.points}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
