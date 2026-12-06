# Foresight: design doc appendix

Reference material that supports the [design doc in the README](../README.md#1-model), kept out of it so the doc stays within five pages. The [architecture doc](../ARCHITECTURE.md) draws the system and each flow as diagrams.

- [A. API reference](#a-api-reference)
- [B. Authentication and sign-in protection](#b-authentication-and-sign-in-protection)
- [C. Code layout and extension points](#c-code-layout-and-extension-points)
- [D. Trade-offs and limitations in full](#d-trade-offs-and-limitations-in-full)

## A. API reference

All dates are `YYYY-MM-DD`. Every route that takes `date` defaults to the system date. Every write accepts `?dryRun=true`, which returns `{dryRun, date, diff, warnings}` and writes nothing. Write responses look like `{changeId, scope, assignments: {added, removed, reattributed, summary}, warnings}`. Every route except `POST /api/auth/login` needs `Authorization: Bearer <token>`. The signed-in user's email is recorded as the actor of every change; clients can't set it. Errors: 400 `invalid_json` (empty or malformed body) or `validation_error` (with `issues`), 401 without a valid token, 404, 409 and 429. Every route below is in the Postman collection [`postman/Foresight.postman_collection.json`](../postman/Foresight.postman_collection.json), with sample bodies and tests.

| Method & path | Request | Response |
|---|---|---|
| `POST /api/auth/login` | `{username, password}` | `{token, tokenType: "Bearer", expiresAt, expiresIn: 3600, user}`, 401 `invalid_credentials` with `attemptsLeft`, or 429 with `Retry-After`: `account_locked` (5 failures for the username) or `too_many_attempts` (20 failures from the client IP). No token needed |
| `GET /api/auth/session` | – | `{user, expiresAt}` for the token sent |
| `POST /api/auth/logout` | – | `{ok: true}`. The token stops working immediately |
| `GET /api/employees/:id/assignments?date=` | – | `{employeeId, date, snapshot, slots: [{policyTypeId, cardinality, policies: [{policyId, policyName, decidedBy: RuleRef, alsoGrantedBy}], rejected: [{…, reason}], tieBroken}]}` |
| `POST /api/resolve` | `{employeeIds?: string[], date?}` | `{date, results: EmployeeResolution[]}`. Omit ids for the whole company |
| `GET /api/employees/:id/explain?date=&policyTypeId=` | – | `{facts, explanation: [{policyTypeName, lines[]}], history: [event + cause]}` |
| `GET /api/employees?date=` | – | Employees employed on the date, with attributes, derived facts and groups |
| `GET /api/employees/:id` | – | Employee with all attribute versions and memberships |
| `POST /api/employees` | `{id, name, hireDate, attributes}` | 201 + write result. A dry run also returns `resolution` for the new hire and `coverage: {gaps, excluded}`: required slots they'd have empty from their first day (today, if backdated) onward, each with `from`/`until`. Checked on every date up to the later of the last scheduled date in the data and the anniversaries where their tenure crosses a threshold some rule uses, so a rule ending after they start, or one that only covers them from year one, is caught |
| `PATCH /api/employees/:id` | `{effectiveDate, changes: {attr: value}}` | Write result / preview diff at the effective date. A dry run also returns `coverage: {gaps, excluded}` for the person, each with `isNew` (caused by this change) |
| `POST /api/employees/:id/terminate` | `{terminationDate}` | Write result. A dry run also returns `coverage` for the people it touches, checked from today to the effective date (entries carry `from`/`until`, as for rules): the leaver and their manager, who may lose a manager-only policy. The leaver's own gaps just end; they aren't `resolved` |
| `GET /api/rules` · `GET /api/rules/:id` | – | Current rules with English `condition` / one rule with `versions[]` |
| `POST /api/rules` | `{name, policyId, priority, selector, effectiveFrom, effectiveTo?, tier?, effect?}` | 201 `{ruleId, …write result}`. Rule dry runs (here, PATCH and DELETE) also return company-wide `coverage: {gaps, excluded, resolved}`: gaps and exclusions marked `isNew`, plus gaps the change fixes. Coverage is checked on every date from today to the rule's latest start/end (old or new), so each entry carries `from`/`until` (`until` null = still so) and each resolved gap a `from` |
| `PATCH /api/rules/:id` | Any subset of the fields above | New version, plus write result |
| `DELETE /api/rules/:id` | – | Write result (soft delete) |
| `GET /api/groups?date=` | – | Groups with members on the date, scheduled joins, and the rules that use each group |
| `POST /api/groups` · `PATCH /api/groups/:id` · `DELETE /api/groups/:id` | `{id, name}` · `{name}` · – | Create, rename, soft-delete. Delete is refused while a rule uses the group or it has current or scheduled members |
| `POST /api/groups/:id/members` | `{employeeId, effectiveDate}` | Write result (`?dryRun=true` previews). A dry run also returns `coverage` for the people it touches, checked from today to the effective date (entries carry `from`/`until`, as for rules) |
| `DELETE /api/groups/:id/members/:employeeId?date=` | – | Write result (`?dryRun=true` previews). A dry run also returns `coverage` for the people it touches, checked from today to the effective date (entries carry `from`/`until`, as for rules) |
| `GET /api/policy-types` | – | Slots with their policies and `required` flag |
| `GET /api/policies/:id/assignees` | – | Who holds this policy today (from the materialised table) |
| `GET /api/audit/changes?entityId=` | – | Change log |
| `GET /api/audit/assignments?employeeId=` or `?changeId=` | – | Assignment events joined to their cause. `changeId` returns every event one change caused (the UI's audit detail view) |
| `POST /api/admin/clock` | `{date}` | Simulates the nightly job: sets the clock and sweeps everyone |
| `POST /api/admin/reconcile` | – | Full sweep; a non-empty diff means drift |
| `GET /api/admin/lockouts` | – | `[{scope: "user" \| "ip", key, failures, lockedUntil}]`: accounts and client IPs locked out right now |
| `POST /api/admin/users/:username/unlock` | – | `{username, wasLocked, lockedUntil, changeId}`. Clears the account's lock and failed sign-ins; logged in the audit trail when a lock was lifted. 404 if there's no such account and nothing to clear |
| `GET /api/system` | – | `{clock}`: the system date ("today") |
| `GET /api/stats` | – | Headline counts for the dashboard |
| `GET /api/coverage?date=` | – | `{date, employees, requiredTypes, gaps[], excluded[]}`: who is missing a required policy (no rule, no default), and who was left out by an exclude rule |
| `GET /api/upcoming?days=90` | – | `[{date, causes[], diff}]`: what will change on its own (scheduled changes, rule windows, anniversaries) and when |

## B. Authentication and sign-in protection

Every `/api` route except sign-in needs a Bearer token. Sign-in is protected by a per-account lockout and a per-IP throttle.

- **Sign-in.** `POST /api/auth/login` checks the password against a salted **scrypt** hash, using a constant-time comparison. It also hashes for unknown usernames, so timing doesn't reveal which usernames exist. On success it returns an **opaque random token** (32 bytes, base64url).
- **Lockout.**
  - After **5 failed sign-ins within 15 minutes**, the username is locked for **5 minutes**.
  - While locked, the API answers 429 `account_locked` with a `Retry-After` header, even for the right password. It doesn't check the password at all, so a locked account can't be used to keep guessing.
  - A successful sign-in resets the count, and so does the lock running out.
  - Usernames are matched case-insensitively. Unknown usernames are counted and locked the same way, so a lockout doesn't reveal which accounts exist.
  - The limits come from `MAX_FAILED_SIGN_INS` and `LOCKOUT_MINUTES`.
  - An admin can lift a lock early with `POST /api/admin/users/:username/unlock`. `GET /api/admin/lockouts` lists what's locked. Each unlock is recorded in the audit log as "Account … unlocked", with the admin as the actor.
- **Per-IP throttling.**
  - After **20 failed sign-ins from one client IP within 15 minutes**, across any usernames, that IP is blocked for **15 minutes**: 429 `too_many_attempts` with `Retry-After`.
  - This stops one client spraying a common password across many accounts. It also caps how many accounts one client can lock (4).
  - A blocked IP is refused before anything else, and its attempts don't count against the usernames it tries.
  - A successful sign-in doesn't reset the IP count, or an attacker with one valid account could keep clearing it. Only time does.
  - The limits come from `MAX_FAILED_SIGN_INS_PER_IP` and `IP_BLOCK_MINUTES`.
- **Which IP** ([`src/api/clientIp.ts`](../src/api/clientIp.ts)).
  - The API uses the connection's own address, which a client can't fake.
  - It reads `X-Forwarded-For` only when the connection comes from a trusted proxy. By default that's loopback, i.e. the Vite dev server, which is configured with `xfwd` to forward the browser's address.
  - Even then it takes the **right-most** entry, the one our proxy appended; anything to its left is client-supplied.
  - `TRUST_PROXY` can be `loopback`, `none`, or a list of proxy IPs.
  - If the address is unknown, per-IP throttling is skipped rather than lumping everyone into one bucket.
- **Bearer on every route.** Middleware on `/api/*` resolves `Authorization: Bearer <token>` to a user. Otherwise it returns **401** with `WWW-Authenticate: Bearer` and `code`: `unauthorized` (missing, unknown or revoked) or `session_expired`.
- **60-minute sessions.** A session lasts `SESSION_TTL_MINUTES` (default 60) from sign-in. Sign-out revokes it at once. Only `sha256(token)` is stored, so a copy of the database can't be replayed. Session times use the real clock, not the demo "today".
- **Actor.** The signed-in user is recorded as the actor of every change; the old `X-Actor` header is ignored.
- **Admin user.** It is created at startup (`admin` / `foresight@123`; override with `ADMIN_PASSWORD`).
- **Why opaque tokens, not JWTs.** The API is the only consumer, so a database lookup per request is cheap, revocation is instant, and there's no signing key to rotate.
- **UI side** (`web/src/stores/session.ts`):
  - The token lives in `sessionStorage`, so it survives a reload but not closing the tab.
  - A timer ends the session at `expiresAt`, re-checked when the tab becomes visible again after sleep.
  - Any 401 also ends it.
  - The router then returns to sign-in with "Your session expired", and comes back to the same page after signing in again.

### Auth tables ([`src/db/schema.ts`](../src/db/schema.ts))

| Table | Key columns | Notes |
|---|---|---|
| `users` | `id`, `username` (unique), `name`, `email`, `role`, `password_hash` | Salted scrypt hash, never the password |
| `sessions` | PK `token_hash`, `user_id`, `created_at`, `expires_at`, `revoked_at` | SHA-256 of the Bearer token, never the token itself. Index on `expires_at` |
| `login_failures` | PK `(scope ∈ {user,ip}, key)`, `failures`, `last_failed_at`, `locked_until` | Failed sign-ins per username (lower-cased) and per client IP. A username's row is deleted on success or by an admin unlock |

### Limits and next steps

- One built-in admin user, with no roles or permissions.
- Lockouts and IP blocks live in the same SQLite database. With several API instances they'd move to a shared store (the Postgres table or Redis), and edge rate limiting would sit at the gateway.
- No UI for unlocking accounts yet (it's an API endpoint).
- No refresh or sliding sessions: you sign in again after 60 minutes.
- Plain HTTP locally, so production needs TLS.

## C. Code layout and extension points

```
src/domain/     pure logic: selector (eval / describe / analyse), resolver, diff, dates
src/db/         schema, connection (+ withRollback), repo (bulk snapshot loading), seed
src/services/   commands (write path + previews), reconciler, forecast (upcoming changes), auth
src/api/        Hono routes, presenters, client IP resolution
test/           resolver unit tests, reconciliation integration + fuzz tests, auth tests
web/src/        Vue UI: api/ (typed client) · stores/ · lib/ (pure, unit-tested: audit wording, rule builder ⇄ selector JSON)
                · components/ · views/ (one folder per page); Vite proxies /api → :5000
```

The UI never builds HTML strings: audit sentences come back as data from `web/src/lib/audit.ts`, so Vue escapes everything. To add a rule input (e.g. `level`), just store the attribute; to add a derived fact, compute it in `loadSnapshots`; to add a slot or policy, insert rows. None of these need resolver changes.

## D. Trade-offs and limitations in full

The longer version of README §4.

- **Effective-dated inputs, computed outputs.** History lives in the inputs (attribute versions, memberships, rule versions), and resolution is computed on demand for any date. This avoids storing an effective-dated *output* timeline, which would have to be rewritten whenever a rule changes retroactively. The cost is that historical reads compute instead of looking up. That's cheap: a resolve is O(rules × predicates) in memory per employee, and batch loads are a handful of indexed queries.
- **Materialise only "today".** Reverse lookups ("who is on the CA sick policy?") and change events are what downstream systems need, and they're served from `assignments`. Keeping that table correct is a recompute-and-diff, which is easy to reason about and self-healing.
- **Postgres in production** (SQLite here for one-command startup):
  - The schema maps directly: JSON becomes JSONB, a `company_id` goes on every table, and row-level security handles tenancy.
  - Selectors stay in JSONB.
  - Commands write an **outbox** row in the same transaction. A worker consumes it to run reconciliation asynchronously and publish assignment events to Payroll, IT and LMS, so the API isn't blocked on large rule edits.
- **Scale.**
  - Reads (resolve and explain) dominate and are per-employee or per-batch.
  - Writes are rare, but a rule edit can fan out to the whole company.
  - At 10k employees × a few hundred rules, a full recompute is seconds in a worker. It can be partitioned by company and employee range.
  - A further optimisation is to index rules by the attributes they read (the `inputsOf` analysis already exists), so only relevant rules are evaluated.
- **Explicit priority over "most specific wins".** Specificity sounds friendly but becomes ambiguous fast (is "CA" more specific than "Engineering"?). An ordered list per slot is what admins can actually reason about, and it matches the UI. Ties are deterministic but flagged.
- **Deny-wins within a tier** matches IAM intuition for multi slots, such as "contractors never get Google Workspace", while letting a manual override still grant access.

### Known limitations and next steps (full)

- **Bitemporality.** Inputs are effective-dated (valid time). Rule edits are versioned, and the change log keeps before and after, but resolution always uses the *current* knowledge. Adding `recorded_at` filtering to all input tables would answer "what did we *think* on date Z?". Today, the `assignment_events` history answers that for anything that was materialised. Example from the sample data: R-005 changed from 3 to 2 years in 2023, so viewing Ben *as of* mid-2022 applies the 2-year version and shows Tenured PTO, while the audit trail correctly shows he got it on 2023-03-01.
- **Future changes overwrite.** An attribute change applies to every later version, so it overrides a different future-scheduled change to the same key. A production version would ask the user which to keep.
- **Out of scope:**
  - Policy configuration. Policies are a read-only catalogue owned by product teams; this engine decides *who* gets them. Employees, rules and groups have full create, edit and delete in the UI.
  - Employee import from an HRIS or CSV (setup step 2 in the README); people are hired one at a time in the UI.
  - Manager as an assignment (it's modelled as an attribute that feeds `isManager`).
  - Multi-tenancy.
  - Auth beyond the basics: roles, refresh tokens, a shared lockout store, TLS ([Appendix B](#limits-and-next-steps)).
  - Async reconciliation via an outbox (it runs synchronously in the request here).

