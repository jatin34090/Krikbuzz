import type { IncomingMessage } from "node:http";
import { isIPv6 } from "node:net";
import { z } from "zod";

/**
 * The address to count limits against. X-Forwarded-For is believed only behind our own proxy, and only
 * its last entry, which the proxy wrote: the rest is whatever the client sent.
 */
export function clientAddress(req: IncomingMessage, behindProxy: boolean): string {
  const forwarded = behindProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim() : "";
  const address = (forwarded || req.socket.remoteAddress || "unknown").replace(/^::ffff:/, "");
  if (!isIPv6(address)) return address;
  // One IPv6 customer owns a whole /64, so counting single addresses would limit nobody.
  const [head, tail] = address.split("::");
  const left = head.split(":").filter(Boolean);
  const right = tail === undefined ? [] : tail.split(":").filter(Boolean);
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${full.slice(0, 4).join(":")}::/64`;
}

// Control characters break Postgres text. Direction overrides and invisible spaces are used to spoof names
// and slip words past filters. Joiners stay: emoji and Indian scripts need them.
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Text a user typed: cleaned and trimmed. Add length checks after it. */
export const userText = z.string().max(2000).transform((text) => text.replace(UNSAFE, "").trim());

export const MATCH_ID = /^[a-z0-9-]{1,40}$/;
