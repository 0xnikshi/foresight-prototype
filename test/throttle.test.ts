import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import { resolveClientIp } from "../src/api/clientIp.js";
import { openDb, type DB } from "../src/db/connection.js";
import { ensureUser, IP_BLOCK_MINUTES, MAX_FAILED_SIGN_INS_PER_IP, signIn as serviceSignIn } from "../src/services/auth.js";

let db: DB;
let app: ReturnType<typeof createApp>;
let adminToken: string;

/**
 * Node bindings as @hono/node-server passes them, so the real getConnInfo() path runs: `peer` is the socket's
 * address (who actually connected), `forwardedFor` the X-Forwarded-For header.
 */
const from = (peer: string) => ({ incoming: { socket: { remoteAddress: peer } } });

type LoginBody = { token?: string; code?: string; error?: string; attemptsLeft?: number; retryAfter?: number };
async function login(username: string, password: string, peer?: string, forwardedFor?: string) {
  const res = await app.request(
    "/api/auth/login",
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}) },
      body: JSON.stringify({ username, password }),
    },
    peer ? from(peer) : undefined,
  );
  return { res, body: (await res.json()) as LoginBody };
}

const asAdmin = (path: string, method = "GET") => app.request(path, { method, headers: { authorization: `Bearer ${adminToken}` } });
const failures = (scope: "user" | "ip", key: string) =>
  (db.prepare(`SELECT failures FROM login_failures WHERE scope = ? AND key = ?`).get(scope, key) as { failures: number } | undefined)?.failures ?? 0;

beforeEach(async () => {
  db = openDb();
  ensureUser(db, { username: "admin", name: "Admin", email: "admin@foresight.com", role: "HR administrator", password: "foresight@123" });
  ensureUser(db, { username: "priya", name: "Priya", email: "priya@foresight.com", role: "HR administrator", password: "priya-pass" });
  app = createApp(db);
  // The admin signs in from its own address, so the tests' attacker IPs never touch it.
  adminToken = (await login("admin", "foresight@123", "10.0.0.1")).body.token!;
});

describe("client IP resolution", () => {
  it("uses the connection's address when there is no trusted proxy", () => {
    expect(resolveClientIp("203.0.113.7", undefined)).toBe("203.0.113.7");
    // A client talking to the API directly can't choose its IP with a header.
    expect(resolveClientIp("203.0.113.7", "1.2.3.4")).toBe("203.0.113.7");
  });

  it("behind the local proxy, takes the right-most X-Forwarded-For entry (the one the proxy added)", () => {
    expect(resolveClientIp("127.0.0.1", "198.51.100.9")).toBe("198.51.100.9");
    expect(resolveClientIp("::1", "1.2.3.4, 198.51.100.9")).toBe("198.51.100.9");
    expect(resolveClientIp("127.0.0.1", undefined)).toBe("127.0.0.1");
  });

  it("normalises IPv4-mapped IPv6 addresses", () => {
    expect(resolveClientIp("::ffff:203.0.113.7", undefined)).toBe("203.0.113.7");
    expect(resolveClientIp("::ffff:127.0.0.1", "::ffff:198.51.100.9")).toBe("198.51.100.9");
  });

  it("honours TRUST_PROXY: none, or an explicit list of proxy addresses", () => {
    expect(resolveClientIp("127.0.0.1", "198.51.100.9", "none")).toBe("127.0.0.1");
    expect(resolveClientIp("10.1.1.1", "198.51.100.9", "10.1.1.1,10.1.1.2")).toBe("198.51.100.9");
    expect(resolveClientIp("10.9.9.9", "198.51.100.9", "10.1.1.1")).toBe("10.9.9.9");
  });

  it("returns nothing when the connection's address is unknown", () => {
    expect(resolveClientIp(undefined, "198.51.100.9")).toBeUndefined();
  });
});

describe("per-IP sign-in throttling", () => {
  const attacker = "203.0.113.66";

  it(`blocks an IP after ${MAX_FAILED_SIGN_INS_PER_IP} failures across many usernames, before any one account locks`, async () => {
    expect(MAX_FAILED_SIGN_INS_PER_IP).toBe(20);
    expect(IP_BLOCK_MINUTES).toBe(15);
    for (let i = 1; i < MAX_FAILED_SIGN_INS_PER_IP; i++) expect((await login(`user${i}`, "guess", attacker)).res.status).toBe(401);
    const { res, body } = await login("user20", "guess", attacker);
    expect(res.status).toBe(429);
    expect(body.code).toBe("too_many_attempts");
    expect(body.error).toMatch(/from your network; try again in 15 minutes/);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(890);
    expect(Number(res.headers.get("retry-after"))).toBeLessThanOrEqual(900);
    // Spraying one guess per account never locked any account; the IP limit is what stopped it.
    expect(failures("user", "user1")).toBe(1);
  });

  it("refuses even correct credentials from a blocked IP, without counting against the account", async () => {
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_IP; i++) await login(`user${i}`, "guess", attacker);
    const { res, body } = await login("admin", "foresight@123", attacker);
    expect(res.status).toBe(429);
    expect(body.token).toBeUndefined();
    for (let i = 0; i < 10; i++) await login("admin", "wrong", attacker);
    expect(failures("user", "admin")).toBe(0);
  });

  it("leaves other IPs alone", async () => {
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_IP; i++) await login(`user${i}`, "guess", attacker);
    expect((await login("admin", "foresight@123", "198.51.100.20")).res.status).toBe(200);
  });

  it("is not reset by a successful sign-in", async () => {
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_IP - 1; i++) await login(`user${i}`, "guess", attacker);
    expect((await login("priya", "priya-pass", attacker)).res.status).toBe(200);
    expect((await login("someone", "guess", attacker)).body.code).toBe("too_many_attempts");
  });

  it("warns with the lower of the account's and the IP's remaining attempts", async () => {
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_IP - 2; i++) await login(`user${i}`, "guess", attacker);
    expect((await login("admin", "wrong", attacker)).body.attemptsLeft).toBe(1);
  });

  it("unblocks after the block period", () => {
    const t0 = new Date("2026-12-05T10:00:00Z");
    const at = (m: number) => ({ ip: attacker, now: new Date(t0.getTime() + m * 60_000) });
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_IP; i++) serviceSignIn(db, `user${i}`, "guess", at(0));
    expect(serviceSignIn(db, "admin", "foresight@123", at(14.9))).toMatchObject({ ok: false, reason: "throttled" });
    expect(serviceSignIn(db, "admin", "foresight@123", at(15.01))).toMatchObject({ ok: true });
  });

  it("counts each browser separately behind the local proxy, and a spoofed X-Forwarded-For doesn't help", async () => {
    // Through the proxy, the attacker prepends a fake address each time; the proxy appends the real one.
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_IP; i++) await login(`user${i}`, "guess", "127.0.0.1", `10.0.${i}.1, ${attacker}`);
    expect((await login("admin", "foresight@123", "127.0.0.1", `10.9.9.9, ${attacker}`)).body.code).toBe("too_many_attempts");
    // Another browser behind the same proxy is unaffected.
    expect((await login("admin", "foresight@123", "127.0.0.1", "198.51.100.20")).res.status).toBe(200);
  });

  it("ignores X-Forwarded-For from a client that isn't a trusted proxy", async () => {
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_IP; i++) await login(`user${i}`, "guess", attacker, `10.0.${i}.1`);
    expect((await login("admin", "foresight@123", attacker, "10.200.0.1")).body.code).toBe("too_many_attempts");
  });

  it("is skipped when the client IP is unknown, rather than lumping everyone together", async () => {
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_IP + 5; i++) expect((await login(`user${i}`, "guess")).res.status).toBe(401);
  });
});

describe("admin unlock", () => {
  const lockPriya = async () => {
    for (let i = 0; i < 5; i++) await login("priya", "wrong", "198.51.100.30");
    expect((await login("priya", "priya-pass", "198.51.100.30")).body.code).toBe("account_locked");
  };

  it("needs a signed-in admin", async () => {
    expect((await app.request("/api/admin/users/priya/unlock", { method: "POST" })).status).toBe(401);
    expect((await app.request("/api/admin/lockouts")).status).toBe(401);
  });

  it("unlocks a locked account so the person can sign in straight away", async () => {
    await lockPriya();
    const res = await asAdmin("/api/admin/users/priya/unlock", "POST");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ username: "priya", wasLocked: true, changeId: expect.any(Number) });
    expect((await login("priya", "priya-pass", "198.51.100.30")).res.status).toBe(200);
  });

  it("records the unlock in the audit log, with the admin as the actor", async () => {
    await lockPriya();
    const { changeId } = (await (await asAdmin("/api/admin/users/priya/unlock", "POST")).json()) as { changeId: number };
    const row = db.prepare(`SELECT * FROM change_log WHERE id = ?`).get(changeId) as Record<string, string>;
    expect(row).toMatchObject({ actor: "admin@foresight.com", entity_type: "account", entity_id: "priya", action: "unlocked" });
    expect(JSON.parse(row.before!)).toMatchObject({ locked: true, failedSignIns: 5 });
    expect(JSON.parse(row.after!)).toMatchObject({ locked: false, failedSignIns: 0 });
    // It's in the audit API the UI reads, and changes nobody's policies.
    const changes = (await (await asAdmin("/api/audit/changes")).json()) as { id: number }[];
    expect(changes[0]!.id).toBe(changeId);
    expect(await (await asAdmin(`/api/audit/assignments?changeId=${changeId}`)).json()).toEqual([]);
  });

  it("clears partial failures on an account that isn't locked, without an audit entry", async () => {
    for (let i = 0; i < 3; i++) await login("priya", "wrong");
    const before = (db.prepare(`SELECT COUNT(*) AS n FROM change_log`).get() as { n: number }).n;
    expect(await (await asAdmin("/api/admin/users/priya/unlock", "POST")).json()).toMatchObject({ wasLocked: false, changeId: null });
    expect((db.prepare(`SELECT COUNT(*) AS n FROM change_log`).get() as { n: number }).n).toBe(before);
    expect((await login("priya", "wrong")).body.attemptsLeft).toBe(4);
  });

  it("matches the username case-insensitively", async () => {
    await lockPriya();
    expect(await (await asAdmin("/api/admin/users/PRIYA/unlock", "POST")).json()).toMatchObject({ username: "priya", wasLocked: true });
  });

  it("404s for an unknown username with nothing to clear, but can clear a locked made-up one", async () => {
    expect((await asAdmin("/api/admin/users/nobody/unlock", "POST")).status).toBe(404);
    for (let i = 0; i < 5; i++) await login("nobody", "guess");
    expect(await (await asAdmin("/api/admin/users/nobody/unlock", "POST")).json()).toMatchObject({ username: "nobody", wasLocked: true });
  });

  it("lists current lockouts (accounts and IPs) and drops the account once unlocked; IP blocks stay", async () => {
    await lockPriya();
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_IP; i++) await login(`user${i}`, "guess", "203.0.113.66");
    const list = async () => ((await (await asAdmin("/api/admin/lockouts")).json()) as { scope: string; key: string }[]).map((l) => `${l.scope}:${l.key}`);
    expect(await list()).toEqual(expect.arrayContaining(["user:priya", "ip:203.0.113.66"]));
    await asAdmin("/api/admin/users/priya/unlock", "POST");
    expect(await list()).not.toContain("user:priya");
    expect(await list()).toContain("ip:203.0.113.66");
  });
});
