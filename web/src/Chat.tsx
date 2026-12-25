import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { ChatMessage } from "../../shared/types";
import { api, useSession } from "./api";
import type { MatchClient, Snapshot } from "./match-client";
import { Empty } from "./ui";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function Chat({ client, snapshot, onLogin }: { client: MatchClient; snapshot: Snapshot; onLogin(): void }) {
  const session = useSession();
  const { chat } = snapshot;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);

  // Follow new messages, unless the fan has scrolled up to read.
  useLayoutEffect(() => {
    if (atBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [chat]);
  useEffect(() => setError(""), [text]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError("");
    try {
      const { message } = await api<{ message: ChatMessage }>(`/matches/${client.matchId}/chat`, { body: { text: body } });
      atBottom.current = true;
      client.addChat(message);
      setText("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="chat">
      {chat === null ? <p className="note">Loading the chat…</p> : chat.length === 0 ? (
        <Empty title="Nobody has said anything yet">Start the conversation.</Empty>
      ) : (
        <ol ref={list} className="messages" role="log" aria-label="Fan chat" tabIndex={0}
          onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
          {chat.map((m) => (
            <li key={m.id} className={m.userId === session?.user.id ? "own" : undefined}>
              <span className="who">{m.name}<time dateTime={m.at}>{time.format(new Date(m.at))}</time></span>
              <p>{m.text}</p>
            </li>
          ))}
        </ol>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {session ? (
        <form className="composer" onSubmit={send}>
          <label className="visually-hidden" htmlFor="chat-text">Message</label>
          <input id="chat-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={280} placeholder="Say something about the match" autoComplete="off" enterKeyHint="send" />
          <button className="primary" disabled={!text.trim() || sending}>{sending ? "Sending" : "Send"}</button>
        </form>
      ) : <button className="primary wide" onClick={onLogin}>Log in to chat</button>}
    </div>
  );
}
