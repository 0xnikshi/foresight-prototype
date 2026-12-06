import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import { openDb, type DB } from "../src/db/connection.js";
import { ensureUser, FAILURE_WINDOW_MINUTES, LOCKOUT_MINUTES, MAX_FAILED_SIGN_INS, SESSION_TTL_MINUTES, signIn as serviceSignIn } from "../src/services/auth.js";

let db: DB;
let app: ReturnType<typeof createApp>;

const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function signIn(password = "foresight@123", username = "admin") {
  const res = await app.request("/api/auth/login", json({ username, password }));
  return {
    res,
    body: (await res.json()) as {
      token: string;
      tokenType: string;
      expiresIn: number;
      expiresAt: string;
      user: { email: string };
      error?: string;
      code?: string;
      attemptsLeft?: number;
      retryAfter?: number;
      lockedUntil?: string;
    },
  };
}

beforeEach(() => {
  db = openDb();
  ensureUser(db, { username: "admin", name: "Admin", email: "admin@foresight.com", role: "HR administrator", password: "foresight@123" });
  app = createApp(db);
});

describe("Bearer authentication", () => {
  it("rejects API calls without a token", async () => {
    const res = await app.request("/api/system");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer /);
    expect(await res.json()).toMatchObject({ code: "unauthorized" });
  });

  it("rejects a wrong password, without saying which part was wrong", async () => {
    const { res, body } = await signIn("nope");
    expect(res.status).toBe(401);
    expect(body).toMatchObject({ error: "Incorrect username or password" });
  });

  it("issues a Bearer token valid for 60 minutes that unlocks the API", async () => {
    const { res, body } = await signIn();
    expect(res.status).toBe(200);
    expect(body.tokenType).toBe("Bearer");
    expect(SESSION_TTL_MINUTES).toBe(60);
    expect(body.expiresIn).toBe(3600);
    expect(Date.parse(body.expiresAt) - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(body.user.email).toBe("admin@foresight.com");

    const ok = await app.request("/api/auth/session", { headers: bearer(body.token) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ user: { username: "admin" }, expiresAt: body.expiresAt });
  });

  it("stores only a hash of the token and of the password", async () => {
    const { body } = await signIn();
    const stored = db.prepare(`SELECT token_hash FROM sessions`).all() as { token_hash: string }[];
    expect(stored.map((s) => s.token_hash)).not.toContain(body.token);
    const user = db.prepare(`SELECT password_hash FROM users`).get() as { password_hash: string };
    expect(user.password_hash).toMatch(/^scrypt\$/);
    expect(user.password_hash).not.toContain("foresight@123");
  });

  it("records the signed-in user as the actor and ignores X-Actor", async () => {
    const { body } = await signIn();
    const res = await app.request("/api/groups", json({ id: "sales-leads", name: "Sales leads" }, { ...bearer(body.token), "x-actor": "someone-else@evil.test" }));
    expect(res.status).toBe(201);
    const row = db.prepare(`SELECT actor FROM change_log WHERE entity_id = 'sales-leads'`).get() as { actor: string };
    expect(row.actor).toBe("admin@foresight.com");
  });

  it("expires sessions after their window", async () => {
    const { body } = await signIn();
    db.prepare(`UPDATE sessions SET expires_at = ?`).run(new Date(Date.now() - 1000).toISOString());
    const res = await app.request("/api/system", { headers: bearer(body.token) });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "session_expired" });
  });

  it("revokes the token on sign-out", async () => {
    const { body } = await signIn();
    expect((await app.request("/api/auth/logout", { method: "POST", headers: bearer(body.token) })).status).toBe(200);
    const res = await app.request("/api/system", { headers: bearer(body.token) });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "unauthorized" });
  });

  it("rejects malformed and made-up tokens", async () => {
    for (const header of ["Basic YWRtaW46Zm9yZXNpZ2h0QDEyMw==", "Bearer", "Bearer not-a-real-token"]) {
      const res = await app.request("/api/system", { headers: { authorization: header } });
      expect(res.status).toBe(401);
    }
  });
});

describe("Request bodies", () => {
  const post = (body?: string) => ({ method: "POST", headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body }) });

  it("answers 400, not 500, when sign-in has an empty or malformed body, and doesn't count it as a failed sign-in", async () => {
    for (const body of [undefined, "", "{", "not json"]) {
      const res = await app.request("/api/auth/login", post(body));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_json" });
    }
    const { body } = await signIn("wrong");
    expect(body.attemptsLeft).toBe(MAX_FAILED_SIGN_INS - 1);
  });

  it("answers 400 with the missing fields when the JSON is valid but incomplete", async () => {
    const res = await app.request("/api/auth/login", post("{}"));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(body.error).toBe("validation_error");
    expect(body.issues.map((i) => i.path[0]).sort()).toEqual(["password", "username"]);
  });

  it("answers 400 for an empty body on signed-in writes too, including a rule edit", async () => {
    const { body: session } = await signIn();
    for (const [method, path] of [["POST", "/api/rules"], ["PATCH", "/api/rules/R-001"], ["PATCH", "/api/employees/E-001"], ["POST", "/api/admin/clock"]]) {
      const res = await app.request(path!, { method, headers: { "content-type": "application/json", ...bearer(session.token) } });
      expect(res.status, `${method} ${path}`).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_json" });
    }
  });
});

describe("Login lockout", () => {
  const T0 = new Date("2026-12-05T10:00:00Z");
  const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
  const sessionCount = () => (db.prepare(`SELECT COUNT(*) AS n FROM sessions`).get() as { n: number }).n;

  it("defaults to 5 failures and a 5-minute lock", () => {
    expect(MAX_FAILED_SIGN_INS).toBe(5);
    expect(LOCKOUT_MINUTES).toBe(5);
  });

  it("counts down attempts, then locks on the 5th failure with 429 and Retry-After", async () => {
    for (const left of [4, 3, 2, 1]) {
      const { res, body } = await signIn("wrong");
      expect(res.status).toBe(401);
      expect(body).toMatchObject({ code: "invalid_credentials", attemptsLeft: left });
    }
    const { res, body } = await signIn("wrong");
    expect(res.status).toBe(429);
    expect(body.code).toBe("account_locked");
    expect(body.error).toMatch(/locked; try again in 5 minutes/);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(290);
    expect(Number(res.headers.get("retry-after"))).toBeLessThanOrEqual(300);
    expect(body.retryAfter).toBe(Number(res.headers.get("retry-after")));
  });

  it("refuses even the correct password while locked, and issues no token", async () => {
    for (let i = 0; i < 5; i++) await signIn("wrong");
    const { res, body } = await signIn("foresight@123");
    expect(res.status).toBe(429);
    expect(body.token).toBeUndefined();
    expect(sessionCount()).toBe(0);
  });

  it("unlocks after the lockout period and starts a fresh count", () => {
    for (let i = 0; i < 5; i++) serviceSignIn(db, "admin", "wrong", { now: at(0) });
    expect(serviceSignIn(db, "admin", "foresight@123", { now: at(4.9) })).toMatchObject({ ok: false, reason: "locked" });
    // Just after the lock runs out: a wrong password is a fresh first failure, not an instant re-lock.
    expect(serviceSignIn(db, "admin", "wrong", { now: at(5.01) })).toMatchObject({ ok: false, reason: "invalid", attemptsLeft: 4 });
    expect(serviceSignIn(db, "admin", "foresight@123", { now: at(5.02) })).toMatchObject({ ok: true });
  });

  it("reports the remaining lock time", () => {
    for (let i = 0; i < 5; i++) serviceSignIn(db, "admin", "wrong", { now: at(0) });
    expect(serviceSignIn(db, "admin", "wrong", { now: at(3) })).toMatchObject({ reason: "locked", retryAfter: 120, until: at(5).toISOString() });
  });

  it("does not extend the lock when attempts keep coming in", () => {
    for (let i = 0; i < 5; i++) serviceSignIn(db, "admin", "wrong", { now: at(0) });
    for (let m = 1; m < 5; m++) serviceSignIn(db, "admin", "wrong", { now: at(m) });
    expect(serviceSignIn(db, "admin", "foresight@123", { now: at(5.01) })).toMatchObject({ ok: true });
  });

  it("resets the count after a successful sign-in", () => {
    for (let i = 0; i < 4; i++) serviceSignIn(db, "admin", "wrong", { now: at(0) });
    expect(serviceSignIn(db, "admin", "foresight@123", { now: at(1) })).toMatchObject({ ok: true });
    expect(serviceSignIn(db, "admin", "wrong", { now: at(2) })).toMatchObject({ reason: "invalid", attemptsLeft: 4 });
  });

  it(`forgets failures older than ${FAILURE_WINDOW_MINUTES} minutes`, () => {
    for (let i = 0; i < 4; i++) serviceSignIn(db, "admin", "wrong", { now: at(0) });
    expect(serviceSignIn(db, "admin", "wrong", { now: at(FAILURE_WINDOW_MINUTES + 1) })).toMatchObject({ reason: "invalid", attemptsLeft: 4 });
  });

  it("locks per username: another account is unaffected", async () => {
    ensureUser(db, { username: "priya", name: "Priya", email: "priya@foresight.com", role: "HR administrator", password: "other-pass" });
    for (let i = 0; i < 5; i++) await signIn("wrong", "priya");
    expect((await signIn("other-pass", "priya")).res.status).toBe(429);
    expect((await signIn()).res.status).toBe(200);
  });

  it("treats usernames case-insensitively, so 'ADMIN' can't be used to dodge the lock", async () => {
    for (const u of ["admin", "ADMIN", "Admin", "aDmIn", "admin"]) await signIn("wrong", u);
    expect((await signIn()).res.status).toBe(429);
  });

  it("locks unknown usernames the same way, so a lockout doesn't reveal which accounts exist", async () => {
    const real: number[] = [];
    const fake: number[] = [];
    for (let i = 0; i < 6; i++) {
      real.push((await signIn("wrong", "admin")).res.status);
      const { res, body } = await signIn("wrong", "nobody");
      fake.push(res.status);
      if (i < 4) expect(body.attemptsLeft).toBe(4 - i);
    }
    expect(fake).toEqual(real);
    expect(real).toEqual([401, 401, 401, 401, 429, 429]);
  });
});

