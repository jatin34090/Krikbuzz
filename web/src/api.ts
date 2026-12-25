import { useSyncExternalStore } from "react";

export interface Session {
  token: string;
  user: { id: string; email: string; name: string; role: "fan" | "admin" };
}

const KEY = "krikbuzz.session";
const listeners = new Set<() => void>();
let session: Session | null = read();

function read(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

export function setSession(next: Session | null) {
  session = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    // Private mode without storage: the session lasts until the tab closes.
  }
  listeners.forEach((l) => l());
}

export const useSession = () =>
  useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => session);

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method ?? (options.body ? "POST" : "GET"),
      headers: {
        ...(options.body ? { "content-type": "application/json" } : {}),
        ...(session ? { authorization: `Bearer ${session.token}` } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(0, "network", "Can't reach the server. Check your connection and try again.");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (data?.error?.code === "bad_token") setSession(null);
    throw new ApiError(res.status, data?.error?.code ?? "unknown", data?.error?.message ?? "The server didn't answer properly. Try again.");
  }
  return data;
}
