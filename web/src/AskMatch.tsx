import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "./api";

interface Exchange {
  id: number;
  question: string;
  answer: string | null;
  error: boolean;
}

const EXAMPLES = ["Who is the top scorer?", "What do they need to win?", "Who has the best bowling figures?", "How many sixes so far?"];
const Recognition: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export function AskMatch({ matchId }: { matchId: string }) {
  const [log, setLog] = useState<Exchange[]>([]);
  const [text, setText] = useState("");
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const recognition = useRef<any>(null);
  const nextId = useRef(0);
  const busy = log.some((e) => e.answer === null);

  useEffect(() => () => {
    recognition.current?.abort();
    window.speechSynthesis?.cancel();
  }, []);

  async function ask(question: string, speak = false) {
    if (!question.trim() || busy) return;
    const id = nextId.current++;
    const settle = (answer: string, error: boolean) => setLog((l) => l.map((e) => (e.id === id ? { ...e, answer, error } : e)));
    setLog((l) => [{ id, question, answer: null, error: false }, ...l].slice(0, 20));
    setText("");
    try {
      const { answer } = await api<{ answer: string }>(`/matches/${matchId}/ask`, { body: { question } });
      settle(answer, false);
      if (speak && window.speechSynthesis) speechSynthesis.speak(new SpeechSynthesisUtterance(answer));
    } catch (err) {
      settle((err as Error).message, true);
    }
  }

  function listen() {
    if (listening) return recognition.current?.stop();
    setVoiceError("");
    window.speechSynthesis?.cancel();
    const r = new Recognition();
    recognition.current = r;
    r.lang = "en-IN";
    r.onresult = (event: any) => void ask(event.results[0][0].transcript, true);
    r.onerror = (event: any) => setVoiceError(
      event.error === "not-allowed" ? "Allow the microphone in your browser settings to ask by voice."
        : event.error === "no-speech" ? "Didn't hear anything. Tap Speak and try again."
        : event.error === "aborted" ? "" : "Voice isn't working right now. Type your question instead.");
    r.onend = () => setListening(false);
    r.start();
    setListening(true);
  }

  return (
    <div className="ask">
      <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); void ask(text); }}>
        <label className="visually-hidden" htmlFor="ask-text">Your question</label>
        <input id="ask-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={300} placeholder="Ask about this match" autoComplete="off" enterKeyHint="send" />
        {Recognition && <button type="button" className="quiet" aria-pressed={listening} onClick={listen}>{listening ? "Stop" : "Speak"}</button>}
        <button className="primary" disabled={!text.trim() || busy}>Ask</button>
      </form>
      {listening && <p className="note" role="status">Listening…</p>}
      {voiceError && <p className="error" role="alert">{voiceError}</p>}
      <div className="examples">
        {EXAMPLES.map((q) => <button key={q} className="quiet" disabled={busy} onClick={() => void ask(q)}>{q}</button>)}
      </div>
      <ol className="answers" aria-live="polite">
        {log.map((e) => (
          <li key={e.id}>
            <p className="question">{e.question}</p>
            <p className={e.error ? "error" : "answer"}>{e.answer ?? "Checking the scorecard…"}</p>
          </li>
        ))}
      </ol>
      <p className="note">Every figure is worked out from the balls bowled in this match. If they don't hold the answer, you'll be told so.</p>
    </div>
  );
}
