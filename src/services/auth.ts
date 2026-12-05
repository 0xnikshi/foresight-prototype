/**
 * Authentication: username + password sign-in that issues an opaque Bearer token valid for a fixed window
 * (60 minutes by default). Every /api route except sign-in requires the token, and the signed-in user is
 * the actor recorded in the audit log.
 *
 * Opaque tokens rather than JWTs: the API is the only consumer, sessions can be revoked instantly on
 * sign-out, and there is no signing key to manage. Only a SHA-256 hash of each token is stored.
 * Session times use the real clock, not the demo "today" or the seed's historical wall clock.
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DB } from "../db/connection.js";

export const SESSION_TTL_MINUTES = Number(process.env.SESSION_TTL_MINUTES ?? 60);

export interface AuthUser {
  id: string;
  username: string;
  name: string;
  email: string;
  role: string;
}

export interface Session {
  token: string;
  tokenType: "Bearer";
  expiresAt: string;
  /** Seconds until expiry. */
  expiresIn: number;
  user: AuthUser;
}

export type AuthResult = { ok: true; user: AuthUser; expiresAt: string } | { ok: false; reason: "missing" | "invalid" | "expired" };

// ------------------------------------------------------------ passwords

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = scryptSync(password, Buffer.from(salt, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}

const sha256 = (token: string) => createHash("sha256").update(token).digest("hex");

// ------------------------------------------------------------ users

/** Create the user if the username doesn't exist yet (idempotent; used at startup for the demo admin). */
export function ensureUser(db: DB, u: Omit<AuthUser, "id"> & { id?: string; password: string }) {
  const exists = db.prepare(`SELECT 1 FROM users WHERE username = ?`).get(u.username);
  if (exists) return;
  db.prepare(`INSERT INTO users (id, username, name, email, role, password_hash) VALUES (?, ?, ?, ?, ?, ?)`).run(
    u.id ?? `U-${u.username}`,
    u.username,
    u.name,
    u.email,
    u.role,
    hashPassword(u.password),
  );
}

const USER_COLUMNS = `u.id, u.username, u.name, u.email, u.role`;

// ------------------------------------------------------------ lockout and throttling
//
// Two counters of failed sign-ins, kept in login_failures:
//  - per username: MAX_FAILED_SIGN_INS (5) failures lock that account for LOCKOUT_MINUTES (5). Protects one
//    account from password guessing. A successful sign-in or an admin unlock clears it.
//  - per client IP: MAX_FAILED_SIGN_INS_PER_IP (20) failures, across any usernames, block that IP for
//    IP_BLOCK_MINUTES (15). Stops one client spraying many accounts, which also caps how many accounts a single
//    client can lock. Only time clears it: a successful sign-in doesn't, or an attacker with one valid
//    account could keep resetting it.
// Both forget failures older than FAILURE_WINDOW_MINUTES (15) since the last one.

/** Failed sign-ins allowed within the window before the account is locked. */
export const MAX_FAILED_SIGN_INS = Number(process.env.MAX_FAILED_SIGN_INS ?? 5);
/** How long a locked account stays locked. */
export const LOCKOUT_MINUTES = Number(process.env.LOCKOUT_MINUTES ?? 5);
/** Failed sign-ins allowed from one client IP (any usernames) within the window before the IP is blocked. */
export const MAX_FAILED_SIGN_INS_PER_IP = Number(process.env.MAX_FAILED_SIGN_INS_PER_IP ?? 20);
/** How long a blocked IP stays blocked. */
export const IP_BLOCK_MINUTES = Number(process.env.IP_BLOCK_MINUTES ?? 15);
/** Failures older than this are forgotten, so a typo now and then never adds up to a lockout. */
export const FAILURE_WINDOW_MINUTES = 15;

type Scope = "user" | "ip";
const LIMITS: Record<Scope, { max: number; minutes: number }> = {
  user: { max: MAX_FAILED_SIGN_INS, minutes: LOCKOUT_MINUTES },
  ip: { max: MAX_FAILED_SIGN_INS_PER_IP, minutes: IP_BLOCK_MINUTES },
};

export type SignInResult =
  | { ok: true; session: Session }
  /** Wrong username or password (deliberately the same answer for both). */
  | { ok: false; reason: "invalid"; attemptsLeft: number }
  /** This account had too many failures: refused without checking the password until `until`. */
  | { ok: false; reason: "locked"; until: string; retryAfter: number }
  /** This client IP had too many failures: refused without checking anything until `until`. */
  | { ok: false; reason: "throttled"; until: string; retryAfter: number };

export interface SignInOptions {
  /** The client's IP. Without one (e.g. unknown connection), only the per-username lockout applies. */
  ip?: string;
  now?: Date;
}

interface FailureRow {
  failures: number;
  last_failed_at: string;
  locked_until: string | null;
}

const minutesAfter = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);
const secondsUntil = (until: string, now: Date) => Math.max(1, Math.ceil((Date.parse(until) - now.getTime()) / 1000));

const getFailures = (db: DB, scope: Scope, key: string) =>
  db.prepare(`SELECT failures, last_failed_at, locked_until FROM login_failures WHERE scope = ? AND key = ?`).get(scope, key) as FailureRow | undefined;

/** The active lock's end, if this key is locked right now. */
const lockedUntil = (row: FailureRow | undefined, now: Date) => (row?.locked_until && row.locked_until > now.toISOString() ? row.locked_until : null);

/** Count one failure; the one that reaches the limit locks the key. A lock that has run out starts a fresh count. */
function recordFailure(db: DB, scope: Scope, key: string, now: Date): { left: number; lockedUntil: string | null } {
  const prior = getFailures(db, scope, key);
  const failures = (prior && !prior.locked_until ? prior.failures : 0) + 1;
  const { max, minutes } = LIMITS[scope];
  const until = failures >= max ? minutesAfter(now, minutes).toISOString() : null;
  db.prepare(
    `INSERT INTO login_failures (scope, key, failures, last_failed_at, locked_until) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(scope, key) DO UPDATE SET failures = excluded.failures, last_failed_at = excluded.last_failed_at, locked_until = excluded.locked_until`,
  ).run(scope, key, failures, now.toISOString(), until);
  return { left: Math.max(0, max - failures), lockedUntil: until };
}

/**
 * Check credentials and start a session.
 * Order matters: a blocked IP is refused before anything else (it doesn't even count against the username),
 * then a locked username is refused without checking the password, so neither can be used to keep guessing.
 */
export function signIn(db: DB, username: string, password: string, { ip, now = new Date() }: SignInOptions = {}): SignInResult {
  const key = username.toLowerCase();
  const nowIso = now.toISOString();
  // Housekeeping: forget stale failures (keeps the table small when someone tries many random usernames or IPs).
  db.prepare(`DELETE FROM login_failures WHERE last_failed_at < ? AND (locked_until IS NULL OR locked_until <= ?)`).run(
    minutesAfter(now, -FAILURE_WINDOW_MINUTES).toISOString(),
    nowIso,
  );

  const ipBlock = ip ? lockedUntil(getFailures(db, "ip", ip), now) : null;
  if (ipBlock) return { ok: false, reason: "throttled", until: ipBlock, retryAfter: secondsUntil(ipBlock, now) };
  const userLock = lockedUntil(getFailures(db, "user", key), now);
  if (userLock) return { ok: false, reason: "locked", until: userLock, retryAfter: secondsUntil(userLock, now) };

  const row = db.prepare(`SELECT ${USER_COLUMNS}, u.password_hash FROM users u WHERE u.username = ?`).get(username) as
    | (AuthUser & { password_hash: string })
    | undefined;
  // Hash even for unknown users, so response time doesn't reveal which usernames exist.
  const ok = row ? verifyPassword(password, row.password_hash) : (verifyPassword(password, hashPassword("timing-pad")), false);

  if (!row || !ok) {
    const user = recordFailure(db, "user", key, now);
    const byIp = ip ? recordFailure(db, "ip", ip, now) : null;
    if (user.lockedUntil) return { ok: false, reason: "locked", until: user.lockedUntil, retryAfter: secondsUntil(user.lockedUntil, now) };
    if (byIp?.lockedUntil) return { ok: false, reason: "throttled", until: byIp.lockedUntil, retryAfter: secondsUntil(byIp.lockedUntil, now) };
    return { ok: false, reason: "invalid", attemptsLeft: Math.min(user.left, byIp?.left ?? Infinity) };
  }

  db.prepare(`DELETE FROM login_failures WHERE scope = 'user' AND key = ?`).run(key);
  return { ok: true, session: startSession(db, row, now) };
}

export interface Lockout {
  scope: Scope;
  /** The username (lower-cased) or IP. */
  key: string;
  failures: number;
  lockedUntil: string;
}

/** Accounts and IPs that are locked right now. */
export function listLockouts(db: DB, now = new Date()): Lockout[] {
  return db
    .prepare(`SELECT scope, key, failures, locked_until AS lockedUntil FROM login_failures WHERE locked_until > ? ORDER BY scope DESC, locked_until`)
    .all(now.toISOString()) as Lockout[];
}

export type UnlockResult = { found: false } | { found: true; username: string; wasLocked: boolean; lockedUntil: string | null; failures: number };

/**
 * Admin unlock: clear a username's failed sign-ins and any lock, so they can sign in straight away.
 * Works for unknown usernames that were locked too (found = false only when there's no such user and nothing to clear).
 * IP blocks aren't cleared here; they run out on their own.
 */
export function unlockUser(db: DB, username: string, now = new Date()): UnlockResult {
  const key = username.toLowerCase();
  const user = db.prepare(`SELECT username FROM users WHERE lower(username) = ?`).get(key) as { username: string } | undefined;
  const row = getFailures(db, "user", key);
  if (!user && !row) return { found: false };
  db.prepare(`DELETE FROM login_failures WHERE scope = 'user' AND key = ?`).run(key);
  const until = lockedUntil(row, now);
  return { found: true, username: user?.username ?? key, wasLocked: until !== null, lockedUntil: until, failures: row?.failures ?? 0 };
}

// ------------------------------------------------------------ sessions

function startSession(db: DB, row: AuthUser & { password_hash: string }, now: Date): Session {
  db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(now.toISOString());
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MINUTES * 60_000).toISOString();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`).run(sha256(token), row.id, now.toISOString(), expiresAt);
  const { password_hash: _ignored, ...user } = row;
  return { token, tokenType: "Bearer", expiresAt, expiresIn: SESSION_TTL_MINUTES * 60, user };
}

/** Resolve a Bearer token to its user, if the session exists, isn't revoked and hasn't expired. */
export function authenticate(db: DB, token: string | undefined, now = new Date()): AuthResult {
  if (!token) return { ok: false, reason: "missing" };
  const row = db
    .prepare(`SELECT ${USER_COLUMNS}, s.expires_at, s.revoked_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`)
    .get(sha256(token)) as (AuthUser & { expires_at: string; revoked_at: string | null }) | undefined;
  if (!row || row.revoked_at) return { ok: false, reason: "invalid" };
  if (row.expires_at <= now.toISOString()) return { ok: false, reason: "expired" };
  const { expires_at, revoked_at: _r, ...user } = row;
  return { ok: true, user, expiresAt: expires_at };
}

/** Sign out: the token stops working immediately. */
export function revoke(db: DB, token: string, now = new Date()) {
  db.prepare(`UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL`).run(now.toISOString(), sha256(token));
}

/** "Bearer abc" → "abc". */
export const bearerToken = (header: string | undefined) => {
  const m = header?.match(/^Bearer\s+(\S+)$/i);
  return m?.[1];
};
