import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { MatchInfo } from "../../shared/types";
import { api, setSession, useSession } from "./api";
import { AskMatch } from "./AskMatch";
import { AuthDialog } from "./AuthDialog";
import { Board } from "./Board";
import { Chat } from "./Chat";
import { Feed } from "./Feed";
import { MatchClient } from "./match-client";
import { Predict } from "./Predict";
import { alertsOn, pushSupported, turnOff, turnOn } from "./push";
import { Scorecard } from "./Scorecard";
import { Tabs, useMediaQuery, type Tab } from "./ui";

const matchFromUrl = () => new URLSearchParams(location.search).get("match") ?? "demo";

export function App() {
  const session = useSession();
  const [matchId, setMatchId] = useState(matchFromUrl);
  const [matches, setMatches] = useState<MatchInfo[]>([]);
  const [auth, setAuth] = useState(false);

  useEffect(() => {
    api<{ matches: MatchInfo[] }>("/matches").then((r) => setMatches(r.matches), () => {});
    const back = () => setMatchId(matchFromUrl());
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  function open(id: string) {
    if (id === matchId) return;
    history.pushState(null, "", id === "demo" ? "/" : `/?match=${id}`);
    setMatchId(id);
  }

  // A tapped alert opens its own match, even when the site is already open on another one.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "open-match") open(String(event.data.matchId));
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [matchId]);

  return (
    <>
      <header className="top">
        <h1>Krikbuzz <span>Live</span></h1>
        {session ? (
          <div className="account"><span>{session.user.name}</span><button className="quiet" onClick={() => setSession(null)}>Log out</button></div>
        ) : <button className="quiet" onClick={() => setAuth(true)}>Log in</button>}
      </header>
      {matches.length > 1 && (
        <nav className="matches" aria-label="Matches">
          {matches.map((m) => (
            <button key={m.id} aria-current={m.id === matchId ? "page" : undefined} onClick={() => open(m.id)}>{m.home.code} v {m.away.code}</button>
          ))}
        </nav>
      )}
      <MatchCentre key={matchId} matchId={matchId} onLogin={() => setAuth(true)} />
      {auth && <AuthDialog onClose={() => setAuth(false)} />}
    </>
  );
}

function MatchCentre({ matchId, onLogin }: { matchId: string; onLogin(): void }) {
  const client = useMemo(() => new MatchClient(matchId), [matchId]);
  const snapshot = useSyncExternalStore(client.subscribe, client.get);
  const wide = useMediaQuery("(min-width: 900px)");
  const [main, setMain] = useState("live");
  const [side, setSide] = useState("predict");
  useEffect(() => {
    client.start();
    return () => client.stop();
  }, [client]);

  if (snapshot.phase === "error") {
    return (
      <main className="failed">
        <h2>The match didn't load</h2>
        <p role="alert">{snapshot.error}</p>
        <button className="primary" onClick={client.reload}>Try again</button>
      </main>
    );
  }
  if (snapshot.phase === "loading") {
    return <main aria-busy="true"><p className="visually-hidden" role="status">Loading the match</p><div className="board skeleton" /><div className="skeleton-lines"><i /><i /><i /><i /></div></main>;
  }

  const mainTabs: Tab[] = [
    { id: "live", label: "Live", content: <Feed snapshot={snapshot} /> },
    { id: "card", label: "Scorecard", content: <Scorecard snapshot={snapshot} /> },
  ];
  const sideTabs: Tab[] = [
    { id: "predict", label: "Predict", content: <Predict snapshot={snapshot} onLogin={onLogin} /> },
    { id: "chat", label: "Chat", content: <Chat client={client} snapshot={snapshot} onLogin={onLogin} /> },
    { id: "ask", label: "Ask", content: <AskMatch matchId={matchId} /> },
  ];

  return (
    <main className={wide ? "wide-layout" : undefined}>
      <div>
        <Board snapshot={snapshot} />
        <MatchActions snapshot={snapshot} />
        {wide ? <Tabs label="Match" tabs={mainTabs} active={main} onChange={setMain} /> : <Tabs docked label="Match centre" tabs={[...mainTabs, ...sideTabs]} active={main} onChange={setMain} />}
      </div>
      {wide && <Tabs label="Fan zone" tabs={sideTabs} active={side} onChange={setSide} />}
    </main>
  );
}

function MatchActions({ snapshot }: { snapshot: ReturnType<MatchClient["get"]> }) {
  const session = useSession();
  const match = snapshot.match!;
  const [alerts, setAlerts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!pushSupported || !session) return;
    let stale = false;
    alertsOn(match.id).then((on) => stale || setAlerts(on), () => {});
    return () => void (stale = true);
  }, [match.id, session]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setMessage("");
    try {
      setMessage(await action());
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const canStart = session?.user.role === "admin" && match.status !== "live";
  const canAlert = session && pushSupported && import.meta.env.PROD;
  if (!canStart && !canAlert) return null;
  return (
    <div className="actions">
      {canStart && (
        <button className="primary" disabled={busy} onClick={() => run(async () => { await api(`/matches/${match.id}/simulate`, { method: "POST" }); return "Match started."; })}>Start match</button>
      )}
      {canAlert && (
        <button className="quiet" aria-pressed={alerts} disabled={busy} onClick={() => run(async () => {
          await (alerts ? turnOff(match.id) : turnOn(match.id));
          setAlerts(!alerts);
          return alerts ? "Wicket alerts are off for this match." : "You'll get an alert for every wicket in this match.";
        })}>{alerts ? "Turn off wicket alerts" : "Get wicket alerts"}</button>
      )}
      <span role="status">{message}</span>
    </div>
  );
}
