import { formatOvers, runRate, type InningsState } from "../../shared/cricket";
import type { Snapshot } from "./match-client";
import { Empty } from "./ui";

export function Scorecard({ snapshot }: { snapshot: Snapshot }) {
  if (!snapshot.balls.length) return <Empty title="No scorecard yet">It fills in once the first ball is bowled.</Empty>;
  return <div className="scorecard">{[...snapshot.state!.innings].reverse().map((inn) => <Innings key={inn.innings} inn={inn} />)}</div>;
}

function Innings({ inn }: { inn: InningsState }) {
  const { wide, noball, bye, legbye } = inn.extras;
  const yetToBat = inn.batting.players.slice(inn.nextBatter);
  return (
    <section aria-labelledby={`inn-${inn.innings}`}>
      <h3 id={`inn-${inn.innings}`} className="innings-head">
        <span>{inn.batting.name}</span>
        <span>{inn.runs}/{inn.wickets} ({formatOvers(inn.legal)})</span>
      </h3>
      <table>
        <thead><tr><th scope="col">Batting</th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Balls">B</abbr></th><th scope="col"><abbr title="Fours">4s</abbr></th><th scope="col"><abbr title="Sixes">6s</abbr></th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr></thead>
        <tbody>
          {inn.batters.map((b) => (
            <tr key={b.name}>
              <th scope="row">{b.name}<small>{b.howOut ?? "not out"}</small></th>
              <td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td>
              <td>{b.balls ? ((b.runs * 100) / b.balls).toFixed(0) : "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note"><b>Extras {wide + noball + bye + legbye}</b> (wd {wide}, nb {noball}, b {bye}, lb {legbye})</p>
      {!inn.done && yetToBat.length > 0 && <p className="note"><b>Yet to bat</b> {yetToBat.join(", ")}</p>}
      {inn.bowlers.length > 0 && (
        <table>
          <thead><tr><th scope="col">Bowling</th><th scope="col"><abbr title="Overs">O</abbr></th><th scope="col"><abbr title="Maidens">M</abbr></th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Wickets">W</abbr></th><th scope="col"><abbr title="Economy">Ec</abbr></th></tr></thead>
          <tbody>
            {inn.bowlers.map((b) => (
              <tr key={b.name}>
                <th scope="row">{b.name}</th>
                <td>{formatOvers(b.legal)}</td><td>{b.maidens}</td><td>{b.runs}</td><td><b>{b.wickets}</b></td>
                <td>{b.legal ? runRate(b.runs, b.legal).toFixed(1) : "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {inn.fow.length > 0 && <p className="note"><b>Fall of wickets</b> {inn.fow.map((w) => `${w.wicket}-${w.runs} (${w.out}, ${w.overs})`).join(", ")}</p>}
    </section>
  );
}
