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

// ------------------------------------------------------------ sessions

// ------------------------------------------------------------ lockout

/** Failed sign-ins allowed within the window before the account is locked. */
export const MAX_FAILED_SIGN_INS = Number(process.env.MAX_FAILED_SIGN_INS ?? 5);
/** How long a locked account stays locked. */
export const LOCKOUT_MINUTES = Number(process.env.LOCKOUT_MINUTES ?? 5);
/** Failures older than this are forgotten, so a typo now and then never adds up to a lockout. */
export const FAILURE_WINDOW_MINUTES = 15;

export type SignInResult =
  | { ok: true; session: Session }
  /** Wrong username or password (deliberately the same answer for both). */
  | { ok: false; reason: "invalid"; attemptsLeft: number }
  /** Too many failures: refused without checking the password until `lockedUntil`. */
  | { ok: false; reason: "locked"; lockedUntil: string; retryAfter: number };

interface FailureRow {
  failures: number;
  last_failed_at: string;
  locked_until: string | null;
}

const minutesAfter = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);
const locked = (until: string, now: Date): SignInResult => ({
  ok: false,
  reason: "locked",
  lockedUntil: until,
  retryAfter: Math.max(1, Math.ceil((Date.parse(until) - now.getTime()) / 1000)),
});

/** Record a failed sign-in; the one that reaches the limit locks the account. */
function recordFailure(db: DB, key: string, previous: number, now: Date): SignInResult {
  const failures = previous + 1;
  const lockedUntil = failures >= MAX_FAILED_SIGN_INS ? minutesAfter(now, LOCKOUT_MINUTES).toISOString() : null;
  db.prepare(
    `INSERT INTO login_failures (username, failures, last_failed_at, locked_until) VALUES (?, ?, ?, ?)
     ON CONFLICT(username) DO UPDATE SET failures = excluded.failures, last_failed_at = excluded.last_failed_at, locked_until = excluded.locked_until`,
  ).run(key, failures, now.toISOString(), lockedUntil);
  return lockedUntil ? locked(lockedUntil, now) : { ok: false, reason: "invalid", attemptsLeft: MAX_FAILED_SIGN_INS - failures };
}

// ------------------------------------------------------------ sessions

/**
 * Check credentials and start a session.
 * After MAX_FAILED_SIGN_INS failures within FAILURE_WINDOW_MINUTES, the username is locked for LOCKOUT_MINUTES:
 * every attempt is refused, even with the right password, and the password isn't checked at all, so a
 * locked account can't be used to keep guessing. Unknown usernames are counted and locked the same way.
 */
export function signIn(db: DB, username: string, password: string, now = new Date()): SignInResult {
  const key = username.toLowerCase();
  const nowIso = now.toISOString();
  const windowStart = minutesAfter(now, -FAILURE_WINDOW_MINUTES).toISOString();
  // Housekeeping: forget stale failures (keeps the table small when someone tries many random usernames).
  db.prepare(`DELETE FROM login_failures WHERE last_failed_at < ? AND (locked_until IS NULL OR locked_until <= ?)`).run(windowStart, nowIso);

  const prior = db.prepare(`SELECT failures, last_failed_at, locked_until FROM login_failures WHERE username = ?`).get(key) as FailureRow | undefined;
  if (prior?.locked_until && prior.locked_until > nowIso) return locked(prior.locked_until, now);
  // A lock that has run out starts a fresh count.
  const previous = prior && !prior.locked_until ? prior.failures : 0;

  const row = db.prepare(`SELECT ${USER_COLUMNS}, u.password_hash FROM users u WHERE u.username = ?`).get(username) as
    | (AuthUser & { password_hash: string })
    | undefined;
  // Hash even for unknown users, so response time doesn't reveal which usernames exist.
  const ok = row ? verifyPassword(password, row.password_hash) : (verifyPassword(password, hashPassword("timing-pad")), false);
  if (!row || !ok) return recordFailure(db, key, previous, now);

  db.prepare(`DELETE FROM login_failures WHERE username = ?`).run(key);
  return { ok: true, session: startSession(db, row, now) };
}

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
