/**
 * Which client IP a request came from, for per-IP sign-in throttling.
 *
 * The connection's own address is the only thing a client can't fake. X-Forwarded-For is trusted only when
 * that connection comes from a proxy we run (by default: loopback, i.e. the Vite dev server on :3000, which
 * appends the browser's address). Even then we take the **right-most** entry, the one our proxy added: anything
 * to its left came from the client and could be made up to dodge the throttle.
 *
 * TRUST_PROXY: "loopback" (default) | "none" (never read X-Forwarded-For) | comma-separated proxy IPs.
 */
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

const LOOPBACK = new Set(["127.0.0.1", "::1"]);

/** "::ffff:127.0.0.1" → "127.0.0.1", so IPv4 clients over an IPv6 socket count as one address. */
export const normalizeIp = (ip: string) => ip.trim().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, "$1").toLowerCase();

export function isTrustedProxy(peer: string, trust = process.env.TRUST_PROXY ?? "loopback"): boolean {
  if (trust === "none") return false;
  if (trust === "loopback") return LOOPBACK.has(peer);
  return trust.split(",").map(normalizeIp).includes(peer);
}

/**
 * Resolve the client IP from the socket's peer address and the X-Forwarded-For header.
 * Returns undefined when the peer is unknown, in which case per-IP throttling is skipped rather than lumping
 * every such request into one shared bucket.
 */
export function resolveClientIp(peer: string | undefined, forwardedFor: string | undefined, trust?: string): string | undefined {
  if (!peer) return undefined;
  const direct = normalizeIp(peer);
  if (!forwardedFor || !isTrustedProxy(direct, trust)) return direct;
  const hops = forwardedFor.split(",").map((h) => h.trim()).filter(Boolean);
  const last = hops[hops.length - 1];
  return last ? normalizeIp(last) : direct;
}

/** The client IP for a Hono request served by @hono/node-server. */
export function clientIp(c: Context): string | undefined {
  let peer: string | undefined;
  try {
    peer = getConnInfo(c).remote.address;
  } catch {
    peer = undefined; // not running on a Node socket (e.g. app.request() without bindings)
  }
  return resolveClientIp(peer, c.req.header("x-forwarded-for"));
}
