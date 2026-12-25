import { useEffect, useRef, useState } from "react";
import { ballLabel, currentInnings, formatOvers, OVERS, runRate } from "../../shared/cricket";
import type { Ball } from "../../shared/types";
import type { Snapshot } from "./match-client";
import { runsText } from "./ui";

export function BallChip({ ball }: { ball: Ball }) {
  const kind = ball.wicket ? "wicket" : ball.runsBat === 6 ? "six" : ball.runsBat === 4 ? "four" : ball.extraType ? "extra" : ball.runs === 0 ? "dot" : "runs";
  return <span className={`chip ${kind}`}>{ballLabel(ball)}</span>;
}

/** The painted number plates of a ground's manual scoreboard. A plate turns over when its digit changes. */
const Plates = ({ value }: { value: number }) => (
  <span className="plates" aria-hidden="true">
    {String(value).split("").map((digit, i, all) => <span className="plate" key={`${all.length - i}-${digit}`}>{digit}</span>)}
  </span>
);

const CONNECTION = {
  live: "Live",
  connecting: "Connecting",
  offline: "Reconnecting",
};

export function Board({ snapshot }: { snapshot: Snapshot }) {
  const { match, state, balls, connection, viewers, saved } = snapshot;
  if (!match || !state) return null;
  const inn = currentInnings(state);
  const first = state.innings[0];
  const last = balls.at(-1);
  // Keep showing the over just finished until the next one starts.
  const over = last ? balls.filter((b) => b.innings === last.innings && b.over === last.over) : [];
  const ballsLeft = OVERS * 6 - inn.legal;
  const line = (name: string) => inn.batters.find((b) => b.name === name)!;
  const bowler = inn.bowlers.find((b) => b.name === inn.currentBowler);

  let situation: string;
  if (match.status === "upcoming") situation = "Not started yet";
  else if (state.result) situation = state.result;
  else if (inn.target !== null) situation = `Need ${inn.target - inn.runs} from ${ballsLeft} ball${ballsLeft === 1 ? "" : "s"}. Required rate ${runRate(inn.target - inn.runs, ballsLeft).toFixed(2)}`;
  else situation = `${first.batting.name} batting first`;

  return (
    <section className="board" aria-label="Scoreboard">
      <div className="board-top">
        <span className={`status ${connection}`}>
          {connection === "live" && match.status !== "live" ? "Connected" : CONNECTION[connection]}
        </span>
        {saved && <span>Saved score, may be old</span>}
        {connection === "live" && viewers > 0 && <span>{viewers} watching</span>}
      </div>

      <div className="score">
        <span className="team">{inn.batting.code}</span>
        <Plates value={inn.runs} />
        <span className="slash" aria-hidden="true">/</span>
        <Plates value={inn.wickets} />
        <span className="visually-hidden">{`${inn.batting.name} ${inn.runs} for ${inn.wickets} after ${formatOvers(inn.legal)} overs`}</span>
        <dl className="rates">
          <div><dt>Overs</dt><dd>{formatOvers(inn.legal)}</dd></div>
          <div><dt>Run rate</dt><dd>{runRate(inn.runs, inn.legal).toFixed(2)}</dd></div>
        </dl>
      </div>

      <p className="situation">
        {inn.innings === 2 && <span>{first.batting.code} {first.runs}/{first.wickets} ({formatOvers(first.legal)}). </span>}
        {situation}
      </p>

      {last && !state.done && (
        <div className="crease">
          {[inn.striker, inn.nonStriker].map((name, i) => (
            <span key={name} className={i === 0 ? "on-strike" : undefined}>
              {name}{i === 0 && <><span aria-hidden="true">*</span><span className="visually-hidden"> (on strike)</span></>} <b>{line(name).runs}</b> ({line(name).balls})
            </span>
          ))}
          {bowler && <span className="bowling">{bowler.name} <b>{bowler.wickets}/{bowler.runs}</b> ({formatOvers(bowler.legal)})</span>}
        </div>
      )}
      {last && (
        <div className="this-over">
          <span>Over {last.over}</span>
          <ol aria-label={`Balls in over ${last.over}`}>{over.map((b) => <li key={b.seq}><BallChip ball={b} /></li>)}</ol>
          <span className="over-total">{runsText(over.reduce((n, b) => n + b.runs, 0))}</span>
        </div>
      )}
      <Announcer last={last} />
    </section>
  );
}

/** Reads out wickets, boundaries and the end of each over. Every ball would drown out everything else. */
function Announcer({ last }: { last: Ball | undefined }) {
  const [text, setText] = useState("");
  const heard = useRef<number | null>(null);
  useEffect(() => {
    if (!last || heard.current === last.seq) return;
    const firstLoad = heard.current === null;
    heard.current = last.seq;
    if (firstLoad) return;
    const score = `${last.batting} ${last.score.runs} for ${last.score.wickets}`;
    if (last.wicket) setText(`Wicket! ${last.wicket.out} is out. ${score}`);
    else if (last.runsBat >= 4) setText(`${last.runsBat === 6 ? "Six" : "Four"} by ${last.striker}. ${score}`);
    else if (last.legal && last.ball === 6) setText(`End of over ${last.over}. ${score}`);
  }, [last]);
  return <p className="visually-hidden" aria-live="polite">{text}</p>;
}
