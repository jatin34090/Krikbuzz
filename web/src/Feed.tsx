import { useMemo, useState } from "react";
import type { Ball } from "../../shared/types";
import { BallChip } from "./Board";
import type { Snapshot } from "./match-client";
import { Empty, runsText } from "./ui";

const PAGE = 6;

export function Feed({ snapshot }: { snapshot: Snapshot }) {
  const { balls, summaries, state } = snapshot;
  const [shown, setShown] = useState(PAGE);
  const overs = useMemo(() => {
    const groups: Ball[][] = [];
    for (const ball of balls) {
      const group = groups.at(-1);
      if (group && group[0].over === ball.over && group[0].innings === ball.innings) group.push(ball);
      else groups.push([ball]);
    }
    return groups.reverse();
  }, [balls]);

  if (!balls.length) return <Empty title="No balls bowled yet">Commentary appears here the moment play starts.</Empty>;
  const nameOf = (innings: number) => state!.innings[innings - 1]?.batting.name;

  return (
    <div className="feed">
      {overs.slice(0, shown).map((group, i) => {
        const { innings, over } = group[0];
        const last = group.at(-1)!;
        const endedInnings = i > 0 && overs[i - 1][0].innings !== innings;
        const summary = summaries.find((s) => s.innings === innings);
        const showSummary = summary && (endedInnings || (i === 0 && state!.done));
        return (
          <section key={`${innings}-${over}`} aria-label={`Over ${over}, ${nameOf(innings)}`}>
            {showSummary && (
              <div className="summary">
                <h3>{summary.headline}</h3>
                <ul>{summary.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
                {summary.source === "ai" && <p className="by-ai">Written by AI, checked against the scorecard</p>}
              </div>
            )}
            <h3 className="over-head">
              <span>Over {over}</span>{" "}
              <span>{runsText(group.reduce((n, b) => n + b.runs, 0))}</span>{" "}
              <span>{last.batting} {last.score.runs}/{last.score.wickets}</span>
            </h3>
            <ol className="balls">
              {[...group].reverse().map((ball) => (
                <li key={ball.seq}>
                  <span className="ball-no">{ball.over - 1}.{ball.ball}</span>
                  <BallChip ball={ball} />
                  <p>
                    {ball.commentary}
                    {ball.commentarySource !== "auto" && <abbr className="ai-tag" title="Commentary written by AI">AI</abbr>}
                  </p>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
      {overs.length > shown && <button className="quiet wide" onClick={() => setShown(shown + PAGE)}>Show earlier overs</button>}
    </div>
  );
}
