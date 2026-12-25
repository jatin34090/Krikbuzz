import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, setSession, type Session } from "./api";

export function AuthDialog({ onClose }: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      setSession(await api<Session>(`/auth/${mode}`, { body }));
      dialog.current?.close();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const signup = mode === "signup";
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="auth-title">
      <form onSubmit={submit}>
        <h2 id="auth-title">{signup ? "Create your account" : "Log in"}</h2>
        {signup && <label>Name<input name="name" required maxLength={40} autoComplete="name" /></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password<input name="password" type="password" required minLength={signup ? 6 : 1} autoComplete={signup ? "new-password" : "current-password"} /></label>
        {signup && <p className="note">At least 6 characters.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary wide" disabled={busy}>{busy ? "One moment" : signup ? "Create account" : "Log in"}</button>
        <button type="button" className="quiet wide" onClick={() => { setMode(signup ? "login" : "signup"); setError(""); }}>
          {signup ? "I already have an account" : "Create an account"}
        </button>
        <button type="button" className="quiet wide" onClick={() => dialog.current?.close()}>Cancel</button>
      </form>
    </dialog>
  );
}
