import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z, ZodError } from "zod";
import type { DB } from "../db/connection.js";
import { getClock, getEmployee, getPolicies, getPolicyTypes, getRule, getRules, getRuleVersions, loadCatalog, loadSnapshots } from "../db/repo.js";
import { isISODate } from "../domain/dates.js";
import { resolveEmployee } from "../domain/resolver.js";
import { describe, selectorSchema } from "../domain/selector.js";
import * as auth from "../services/auth.js";
import * as cmd from "../services/commands.js";
import { coverage } from "../services/coverage.js";
import { forecast, stats } from "../services/forecast.js";
import { resolveMany } from "../services/reconciler.js";
import { clientIp } from "./clientIp.js";
import { presentDiff } from "./present.js";

const isoDate = z.string().refine(isISODate, "must be a valid YYYY-MM-DD date");
const attrValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const hireSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  hireDate: isoDate,
  attributes: z.record(z.string(), attrValue),
});
const updateSchema = z.object({ effectiveDate: isoDate, changes: z.record(z.string(), attrValue) });
const terminateSchema = z.object({ terminationDate: isoDate });
const ruleSchema = z.object({
  name: z.string().min(1),
  policyId: z.string().min(1),
  tier: z.enum(["override", "rule"]).default("rule"),
  effect: z.enum(["include", "exclude"]).default("include"),
  priority: z.number().int(),
  selector: selectorSchema,
  effectiveFrom: isoDate,
  effectiveTo: isoDate.nullable().default(null),
});
const memberSchema = z.object({ employeeId: z.string().min(1), effectiveDate: isoDate });
const groupSchema = z.object({ id: z.string().min(1), name: z.string().min(1) });
const renameSchema = z.object({ name: z.string().min(1) });
const resolveSchema = z.object({ employeeIds: z.array(z.string()).optional(), date: isoDate.optional() });
const clockSchema = z.object({ date: isoDate });
const signInSchema = z.object({ username: z.string().min(1), password: z.string().min(1) });

type Env = { Variables: { user: auth.AuthUser; expiresAt: string } };

/** The request body was empty or not JSON. Answered as 400 `invalid_json`, never a 500. */
class InvalidJsonError extends Error {}

export function createApp(db: DB) {
  const app = new Hono<Env>();

  /** Who made a change: always the signed-in user. Clients can't choose (the old X-Actor header is ignored). */
  const actor = (c: Context<Env>) => c.get("user").email;
  const dryRun = (c: Context<Env>) => c.req.query("dryRun") === "true";
  const dateParam = (c: Context<Env>) => {
    const d = c.req.query("date") ?? getClock(db);
    if (!isISODate(d)) throw new HTTPException(400, { message: `Invalid date "${d}"` });
    return d;
  };
  const readJson = async (c: Context<Env>): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      throw new InvalidJsonError("Request body must be valid JSON");
    }
  };
  const body = async <T>(c: Context<Env>, schema: z.ZodType<T>): Promise<T> => schema.parse(await readJson(c));
  const result = (r: cmd.CommandResult) => ({ ...r, assignments: presentDiff(db, r.assignments) });
  const previewOut = (p: cmd.Preview) => ({ dryRun: true, ...p, diff: presentDiff(db, p.diff) });

  app.onError((err, c) => {
    if (err instanceof ZodError) return c.json({ error: "validation_error", issues: err.issues }, 400);
    if (err instanceof InvalidJsonError) return c.json({ error: "invalid_json", message: err.message }, 400);
    if (err instanceof cmd.CommandError) return c.json({ error: err.message }, err.status);
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: "internal_error", message: String(err) }, 500);
  });

  // ------------------------------------------------------------ Authentication
  /**
   * Every /api route needs `Authorization: Bearer <token>` except sign-in. Missing, unknown, revoked and expired
   * tokens all get 401 with a WWW-Authenticate header; `code` tells the client which one (so the UI can say
   * "your session expired").
   */
  const PUBLIC = new Set(["/api/auth/login"]);
  app.use("/api/*", async (c, next) => {
    if (PUBLIC.has(c.req.path)) return next();
    const r = auth.authenticate(db, auth.bearerToken(c.req.header("authorization")));
    if (!r.ok) {
      const message = { missing: "Sign in required", invalid: "Invalid or revoked token", expired: "Your session has expired. Please sign in again." }[r.reason];
      c.header("WWW-Authenticate", `Bearer realm="foresight", error="${r.reason === "missing" ? "invalid_request" : "invalid_token"}"`);
      return c.json({ error: message, code: r.reason === "expired" ? "session_expired" : "unauthorized" }, 401);
    }
    c.set("user", r.user);
    c.set("expiresAt", r.expiresAt);
    await next();
  });

  /**
   * Sign in with username + password. Returns a Bearer token valid for SESSION_TTL_MINUTES (60).
   *  - Wrong credentials: 401 with `attemptsLeft`.
   *  - 5 failures for one username lock that account for 5 minutes: 429 `account_locked`, even with the right password.
   *  - 20 failures from one client IP (any usernames) block that IP for 15 minutes: 429 `too_many_attempts`.
   * Both 429s carry a Retry-After header (seconds).
   */
  app.post("/api/auth/login", async (c) => {
    const { username, password } = await body(c, signInSchema);
    const r = auth.signIn(db, username.trim(), password, { ip: clientIp(c) });
    if (r.ok) return c.json(r.session);
    if (r.reason === "locked" || r.reason === "throttled") {
      c.header("Retry-After", String(r.retryAfter));
      const minutes = Math.ceil(r.retryAfter / 60);
      const wait = `try again in ${minutes} minute${minutes === 1 ? "" : "s"}`;
      return c.json(
        r.reason === "locked"
          ? { error: `Too many failed sign-ins. This account is locked; ${wait}.`, code: "account_locked", lockedUntil: r.until, retryAfter: r.retryAfter }
          : { error: `Too many failed sign-ins from your network; ${wait}.`, code: "too_many_attempts", blockedUntil: r.until, retryAfter: r.retryAfter },
        429,
      );
    }
    return c.json({ error: "Incorrect username or password", code: "invalid_credentials", attemptsLeft: r.attemptsLeft }, 401);
  });

  /** Who is signed in, and when the session ends. */
  app.get("/api/auth/session", (c) => c.json({ user: c.get("user"), expiresAt: c.get("expiresAt") }));

  /** Sign out: revokes this token immediately. */
  app.post("/api/auth/logout", (c) => {
    auth.revoke(db, auth.bearerToken(c.req.header("authorization"))!);
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------ Catalog & system
  app.get("/api/system", (c) => c.json({ clock: getClock(db) }));

  /** Headline numbers for the dashboard. */
  app.get("/api/stats", (c) => c.json(stats(db)));

  /** Changes that will happen on their own (scheduled changes, rule windows, anniversaries) in the next N days. */
  app.get("/api/upcoming", (c) => {
    const days = Number(c.req.query("days") ?? 90);
    if (!Number.isInteger(days) || days < 1 || days > 730) throw new HTTPException(400, { message: "days must be an integer between 1 and 730" });
    return c.json(forecast(db, days).map((e) => ({ ...e, diff: presentDiff(db, e.diff) })));
  });

  /** Coverage check: employees employed on `date` who are missing a required policy (gaps), and those excluded on purpose. */
  app.get("/api/coverage", (c) => c.json(coverage(db, dateParam(c))));

  app.get("/api/policy-types", (c) => {
    const policies = getPolicies(db);
    return c.json(getPolicyTypes(db).map((t) => ({ ...t, policies: policies.filter((p) => p.policyTypeId === t.id) })));
  });

  /** Groups (not deleted) with members on `date`, scheduled joins/leaves after it, and the rules that reference each group. */
  app.get("/api/groups", (c) => {
    const groups = db.prepare(`SELECT id, name FROM groups WHERE deleted_at IS NULL ORDER BY name`).all() as { id: string; name: string }[];
    const date = dateParam(c);
    const members = db.prepare(
      `SELECT employee_id AS id, valid_from AS since, valid_to AS until FROM group_memberships WHERE group_id = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to > ?) ORDER BY valid_from`,
    );
    const upcoming = db.prepare(`SELECT employee_id AS id, valid_from AS since FROM group_memberships WHERE group_id = ? AND valid_from > ? ORDER BY valid_from`);
    return c.json(
      groups.map((g) => ({
        ...g,
        members: members.all(g.id, date, date),
        upcoming: upcoming.all(g.id, date),
        rules: cmd.rulesUsingGroup(db, g.id).map((r) => ({ id: r.id, name: r.name, policyId: r.policyId })),
      })),
    );
  });

  /** Who holds a policy right now? Served from the materialised table (index on policy_id). */
  app.get("/api/policies/:id/assignees", (c) =>
    c.json(
      db
        .prepare(
          `SELECT a.employee_id AS employeeId, e.name AS employeeName, a.rule_id AS ruleId, a.assigned_since AS assignedSince
           FROM assignments a JOIN employees e ON e.id = a.employee_id WHERE a.policy_id = ? ORDER BY a.employee_id`,
        )
        .all(c.req.param("id")),
    ),
  );

  // ------------------------------------------------------------ Employees
  app.get("/api/employees", (c) => {
    const date = dateParam(c);
    const out = (s: ReturnType<typeof loadSnapshots>[number], startsOn?: string) =>
      ({ id: s.employeeId, name: s.name, hireDate: s.hireDate, attributes: s.attributes, derived: s.derived, groups: s.groups, ...(startsOn ? { startsOn } : {}) });
    const list = loadSnapshots(db, date).map((s) => out(s));
    // ?upcoming=true also lists accepted hires whose start date is still ahead, as they'll look on day one.
    if (c.req.query("upcoming") === "true") {
      const future = db.prepare(`SELECT id, hire_date FROM employees WHERE hire_date > ? ORDER BY hire_date, id`).all(date) as { id: string; hire_date: string }[];
      for (const f of future) for (const s of loadSnapshots(db, f.hire_date, [f.id])) list.push(out(s, f.hire_date));
    }
    return c.json(list);
  });

  app.get("/api/employees/:id", (c) => {
    const emp = getEmployee(db, c.req.param("id"));
    return emp ? c.json(emp) : c.json({ error: "not found" }, 404);
  });

  /** Task 2: every policy that applies to one employee on a date, with the deciding rule. */
  app.get("/api/employees/:id/assignments", (c) => {
    const date = dateParam(c);
    const [res] = resolveMany(db, date, [c.req.param("id")]);
    if (!res) return c.json({ error: `Employee ${c.req.param("id")} is not employed on ${date}` }, 404);
    return c.json(res);
  });

  /** "Why does employee X have (or not have) Y on date Z?" */
  app.get("/api/employees/:id/explain", (c) => {
    const id = c.req.param("id");
    const date = dateParam(c);
    const typeId = c.req.query("policyTypeId");
    const [res] = resolveMany(db, date, [id]);
    if (!res) return c.json({ error: `Employee ${id} is not employed on ${date}` }, 404);
    const slots = typeId ? res.slots.filter((s) => s.policyTypeId === typeId) : res.slots;
    const facts = { ...res.snapshot.attributes, ...res.snapshot.derived, groups: res.snapshot.groups };
    const explanation = slots.map((s) => {
      const lines = s.policies.map(
        (p) =>
          `${p.policyName}: assigned by ${p.decidedBy.ruleId ? `rule ${p.decidedBy.ruleId} v${p.decidedBy.ruleVersion}` : "slot default"} "${p.decidedBy.ruleName}" because ${p.decidedBy.condition}` +
          (p.alsoGrantedBy.length ? ` (also granted by: ${p.alsoGrantedBy.map((r) => r.ruleName).join(", ")})` : ""),
      );
      if (!s.policies.length) lines.push(`No ${s.policyTypeName} applies: no rule matched and the slot has no default.`);
      for (const r of s.rejected) lines.push(`Not ${r.policyName}: ${r.reason}`);
      if (s.tieBroken) lines.push(`Warning: two rules tied on priority; resolved by rule id. Consider reprioritising.`);
      return { policyTypeId: s.policyTypeId, policyTypeName: s.policyTypeName, lines };
    });
    const history = db
      .prepare(
        `SELECT e.id, e.as_of AS asOf, e.policy_type_id AS policyTypeId, e.policy_id AS policyId, e.action, e.rule_id AS ruleId, e.rule_version AS ruleVersion,
                l.actor, l.entity_type AS causeType, l.entity_id AS causeId, l.action AS causeAction, l.at AS causeAt
         FROM assignment_events e LEFT JOIN change_log l ON l.id = e.change_id
         WHERE e.employee_id = ? ${typeId ? "AND e.policy_type_id = ?" : ""} ORDER BY e.id`,
      )
      .all(...(typeId ? [id, typeId] : [id]));
    return c.json({ employeeId: id, employeeName: res.employeeName, date, facts, explanation, history });
  });

  /** Onboarding: hire (or ?dryRun=true to preview the policies a new hire would get). */
  app.post("/api/employees", async (c) => {
    const input = await body(c, hireSchema);
    if (dryRun(c)) {
      const snapshot = {
        employeeId: input.id,
        name: input.name,
        date: input.hireDate,
        hireDate: input.hireDate,
        attributes: input.attributes,
        derived: { tenureYears: 0, isManager: false, directReports: 0 },
        groups: [],
      };
      const resolution = resolveEmployee(snapshot, loadCatalog(db));
      // Required slots the new hire would have empty, from their first day onward, each with `from`/`until`
      // (e.g. no holiday calendar for a first hire in a new country, or none once a rule ends after they start).
      const { coverage: cov, ...impact } = cmd.previewHire(db, input, actor(c));
      return c.json({ dryRun: true, resolution, coverage: { gaps: cov.gaps, excluded: cov.excluded }, impact: previewOut(impact) });
    }
    return c.json(result(cmd.hireEmployee(db, input, actor(c))), 201);
  });

  /** Effective-dated attribute change. ?dryRun=true returns the assignment diff on the effective date. */
  app.patch("/api/employees/:id", async (c) => {
    const input = await body(c, updateSchema);
    const id = c.req.param("id");
    return c.json(dryRun(c) ? previewOut(cmd.previewUpdate(db, id, input, actor(c))) : result(cmd.updateEmployee(db, id, input, actor(c))));
  });

  app.post("/api/employees/:id/terminate", async (c) => {
    const { terminationDate } = await body(c, terminateSchema);
    const id = c.req.param("id");
    return c.json(
      dryRun(c) ? previewOut(cmd.previewTermination(db, id, terminationDate, actor(c))) : result(cmd.terminateEmployee(db, id, terminationDate, actor(c))),
    );
  });

  /** Batch resolve: any set of employees (default all) on any date. */
  app.post("/api/resolve", async (c) => {
    const input = await body(c, resolveSchema);
    const date = input.date ?? getClock(db);
    return c.json({ date, results: resolveMany(db, date, input.employeeIds ?? "all") });
  });

  // ------------------------------------------------------------ Rules
  app.get("/api/rules", (c) => {
    const ctx = loadCatalog(db).describe;
    const policies = new Map(getPolicies(db).map((p) => [p.id, p]));
    return c.json(
      getRules(db).map((r) => ({
        ...r,
        policyName: policies.get(r.policyId)?.name,
        policyTypeId: policies.get(r.policyId)?.policyTypeId,
        condition: describe(r.selector, ctx),
      })),
    );
  });

  app.get("/api/rules/:id", (c) => {
    const rule = getRule(db, c.req.param("id"));
    return rule ? c.json({ ...rule, versions: getRuleVersions(db, rule.id) }) : c.json({ error: "not found" }, 404);
  });

  app.post("/api/rules", async (c) => {
    const input = await body(c, ruleSchema);
    if (dryRun(c)) return c.json(previewOut(cmd.previewRuleCreate(db, input, actor(c))));
    const r = cmd.createRule(db, input, actor(c));
    return c.json({ ruleId: r.ruleId, ...result(r) }, 201);
  });

  app.patch("/api/rules/:id", async (c) => {
    const id = c.req.param("id");
    const sent = await readJson(c);
    const patch = ruleSchema.partial().parse(sent);
    // Only keep keys the client sent, so schema defaults never overwrite the current version.
    const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => k in (sent as object))) as Partial<cmd.RuleInput>;
    return c.json(dryRun(c) ? previewOut(cmd.previewRuleUpdate(db, id, clean, actor(c))) : result(cmd.updateRule(db, id, clean, actor(c))));
  });

  app.delete("/api/rules/:id", (c) => {
    const id = c.req.param("id");
    return c.json(dryRun(c) ? previewOut(cmd.previewRuleDelete(db, id, actor(c))) : result(cmd.deleteRule(db, id, actor(c))));
  });

  // ------------------------------------------------------------ Groups
  app.post("/api/groups", async (c) => c.json(result(cmd.createGroup(db, await body(c, groupSchema), actor(c))), 201));
  app.patch("/api/groups/:id", async (c) => c.json(result(cmd.renameGroup(db, c.req.param("id"), (await body(c, renameSchema)).name, actor(c)))));
  app.delete("/api/groups/:id", (c) => c.json(result(cmd.deleteGroup(db, c.req.param("id"), actor(c)))));

  app.post("/api/groups/:id/members", async (c) => {
    const { employeeId, effectiveDate } = await body(c, memberSchema);
    const g = c.req.param("id");
    return c.json(dryRun(c) ? previewOut(cmd.previewAddMember(db, g, employeeId, effectiveDate, actor(c))) : result(cmd.addGroupMember(db, g, employeeId, effectiveDate, actor(c))));
  });

  app.delete("/api/groups/:id/members/:employeeId", (c) => {
    const date = dateParam(c);
    const [g, e] = [c.req.param("id"), c.req.param("employeeId")];
    return c.json(dryRun(c) ? previewOut(cmd.previewRemoveMember(db, g, e, date, actor(c))) : result(cmd.removeGroupMember(db, g, e, date, actor(c))));
  });

  // ------------------------------------------------------------ Audit
  app.get("/api/audit/changes", (c) => {
    const entityId = c.req.query("entityId");
    const rows = db
      .prepare(`SELECT * FROM change_log ${entityId ? "WHERE entity_id = ?" : ""} ORDER BY id DESC LIMIT 200`)
      .all(...(entityId ? [entityId] : [])) as Record<string, unknown>[];
    return c.json(rows.map((r) => ({ ...r, before: r.before ? JSON.parse(r.before as string) : null, after: r.after ? JSON.parse(r.after as string) : null })));
  });

  /** Assignment events, newest first. Filter by `employeeId`, or by `changeId` to get every event one change caused (no limit). */
  app.get("/api/audit/assignments", (c) => {
    const employeeId = c.req.query("employeeId");
    const changeId = c.req.query("changeId");
    const where = changeId ? "WHERE e.change_id = ?" : employeeId ? "WHERE e.employee_id = ?" : "";
    return c.json(
      db
        .prepare(
          `SELECT e.*, l.actor, l.entity_type AS cause_type, l.entity_id AS cause_id, l.action AS cause_action
           FROM assignment_events e LEFT JOIN change_log l ON l.id = e.change_id
           ${where} ORDER BY e.id DESC ${changeId ? "" : "LIMIT 500"}`,
        )
        .all(...(changeId ? [Number(changeId)] : employeeId ? [employeeId] : [])),
    );
  });

  // ------------------------------------------------------------ Admin (jobs)
  /** Simulates the nightly job: move the system date forward and sweep everyone. */
  app.post("/api/admin/clock", async (c) => {
    const { date } = await body(c, clockSchema);
    return c.json(result(cmd.setClock(db, date, actor(c))));
  });

  /** Full recompute. Should be a no-op; any changes it reports are drift that event-driven scoping missed. */
  app.post("/api/admin/reconcile", (c) => c.json(result(cmd.reconcileAll(db, actor(c)))));

  /** Accounts and client IPs locked out right now after too many failed sign-ins. */
  app.get("/api/admin/lockouts", (c) => c.json(auth.listLockouts(db)));

  /**
   * Unlock an account locked after too many failed sign-ins, so the person can sign in straight away.
   * Clears the account's failed-sign-in count too. Logged in the audit trail when a lock was lifted.
   * IP blocks aren't lifted here; they run out on their own.
   */
  app.post("/api/admin/users/:username/unlock", (c) => c.json(cmd.unlockAccount(db, c.req.param("username"), actor(c))));

  return app;
}
