# Foresight: Policy Assignment Engine

**Author:** _<your name>_ · **Demo video:** _<link>_ · **Development recording:** _<link>_

A prototype that decides which policies (pay schedule, PTO, benefits, app access, trainings, …) apply to which employees on any date. It explains every decision and stays correct as people, rules and time change.

Built with TypeScript throughout: a [Hono](https://hono.dev) + SQLite (`better-sqlite3`) + Zod API, and a [Vue 3](https://vuejs.org) + Vite admin UI. Tests use Vitest.

## Run it

Requires Node 20.19 or newer (`nvm use` picks it up from `.nvmrc`).

```bash
npm install     # installs the API and, via postinstall, the UI in web/
npm run dev     # API on :5000 and UI on :3000, both with hot reload
```

Two servers start side by side:

| | URL | What |
|---|---|---|
| **UI** | **http://localhost:3000** | Vue admin app (Vite dev server). It proxies `/api` to the API, so the browser only talks to one origin. |
| **API** | **http://127.0.0.1:5000/api** | Hono + SQLite. JSON only. |

Sign in with **`admin` / `foresight@123`**. The API checks the password and issues a Bearer token valid for **60 minutes**; every other `/api` route requires it (see [Authentication](#authentication)). The sun/moon button in the header switches between light and dark themes. `npm start` runs the same pair without file watching; `npm run dev:api` / `npm run dev:web` start one side only.

> **macOS note:** the AirPlay Receiver listens on port 5000, and `localhost:5000` can resolve to it (you'd get a 403). The API therefore binds `127.0.0.1:5000` explicitly and the UI proxies to that address. Use `127.0.0.1`, not `localhost`, when calling the API directly, or set `PORT` (and `API_URL` for the UI) to move it.

Each API start seeds a fresh in-memory sample company: **6 employees with seven years of history** (9 policy types, 36 rules), with the system date pinned to **2026-12-05** so the demo is reproducible. The seed doesn't insert rows directly. It *replays* the company's life from its founding on 2019-03-01 through the real commands, running the nightly job on every date where something changed on its own, and stamps the audit trail with the historical dates. Set `DB_PATH=foresight.db` to persist data and `CLOCK=YYYY-MM-DD` to change the start date.

```bash
npm test          # 46 API tests (drift fuzz test, forecast check, seeded history, auth and login lockout) + 16 UI tests (audit wording, readable change details)
npm run typecheck # tsc for the API, vue-tsc for the UI
npm run build     # production build of the UI into web/dist
```

### The sample company

| Person | Story | Shows today |
|---|---|---|
| **Ava Chen** (E-001), CEO, CA | Founded the company in 2019. Became a manager when Ben joined. Enhanced 401(k) at 5 years (2024). | Executive unlimited PTO outranks Tenured PTO |
| **Ben Okafor** (E-002), VP Eng | First engineer (2020, NY). Became a manager when Dev joined, moved to CA (2022), got Tenured PTO from a rule edit (2023), promoted to VP. | Many attribute versions; on-call joined and left |
| **Carla Diaz** (E-003), Eng, NY | Joined as a contractor (Dec 2024), converted to full-time (Jul 2025). | NY commuter benefit; 2-year anniversary on Dec 20 |
| **Dev Patel** (E-004), Eng contractor, CA | Contractor since 2022 on weekly pay by contract. Security champion since 2025. | Manual override, contractor exclusion, AWS granted by two rules |
| **Emma Schmidt** (E-005), Sales | Hired in London (2021), moved to Berlin (2023), promoted (2024). | International rules (DE holidays, EU PTO) |
| **Hector Ruiz** (E-006), Ops, CA, hourly | Part-time (2023), full-time (2024), Tenured PTO at 2 years (2025). | CA daily overtime; move to TX scheduled for Jan 15 |

Rules arrive in waves as the company grows. R-005 (Tenured PTO) was edited from 3 to 2 years on 2023-03-01, and R-036 (home-office stipend) ran from April 2020 to April 2022.

### Things to try in the sample data

| Scenario | How |
|---|---|
| Why does Hector get the CA shift policy rather than the US one? | People → Hector → Shift & overtime → "1 rule matched but did not apply" |
| Tenure threshold | Dashboard → Upcoming changes → **Fast-forward to Dec 20, 2026**. Carla reaches 2 years and moves to Tenured PTO. |
| Future-dated relocation | Keep fast-forwarding to Jan 15, 2027. Hector's CA→TX move (entered by HR on Nov 20) swaps CA daily overtime for US weekly overtime and drops CA sick leave and CA trainings. |
| Manual override | Dev (contractor) matches "contractors paid monthly", but a manual override pays him weekly. |
| History | People → Carla → **Policies as of** `2025-03-01` (contractor: no PTO, no Google) vs today. Audit log goes back to 2019: Ben's Tenured PTO was caused by rule R-005 v2, and the nightly job removed the home-office stipend on 2022-04-01. |
| Exclusion | Contractors match "everyone gets Google Workspace", and an exclude rule removes it. |
| Preview an attribute change | People → Carla → *Change attributes…* → `state = CA` → **Preview** |
| Onboarding preview | Onboard → **Preview policies**. Shows every policy and its reason before the employee exists, plus knock-on effects (the manager may become a manager). |
| Rule impact preview | Rules → edit any rule → **Preview impact** (who gains or loses what, plus tie warnings) |
| Audit | Audit log tab, or `GET /api/employees/E-003/explain?date=2026-12-05` |
| What changes next? | Dashboard → **Upcoming changes** lists every date something will change on its own, with the reason and the diff. **Fast-forward to …** jumps there. |

```bash
# Sign in once; the token is valid for 60 minutes.
TOKEN=$(curl -s -X POST 127.0.0.1:5000/api/auth/login -H 'content-type: application/json' \
        -d '{"username":"admin","password":"foresight@123"}' | jq -r .token)
AUTH="Authorization: Bearer $TOKEN"

curl -H "$AUTH" "127.0.0.1:5000/api/employees/E-006/assignments?date=2026-12-05"
curl -H "$AUTH" "127.0.0.1:5000/api/employees/E-006/explain?policyTypeId=shift_policy"
curl -H "$AUTH" -X PATCH "127.0.0.1:5000/api/employees/E-003?dryRun=true" -H 'content-type: application/json' \
     -d '{"effectiveDate":"2027-02-01","changes":{"state":"CA"}}'
```

---

## 1. Model

| Concept | What it is |
|---|---|
| **Policy type** (slot) | A place on the employee that policies fill, with a **cardinality**: `single` (pay schedule, `timeoff.vacation`, `timeoff.sick`) or `multi` (apps, trainings, benefits). "One time-off policy per category" is one slot per category, so cardinality is always a property of the slot. A single slot may have a **default policy**. |
| **Policy** | A concrete option within a slot ("Tenured PTO, 20 days"). Its business config is owned by the feature team, not by this engine. |
| **Rule** | *Who* (a selector) gets *what* (a policy). Fields: `tier` (`rule` or `override`), `effect` (`include` or `exclude`), `priority`, and an effective window `[from, to)`. Rules are versioned and never edited in place. |
| **Selector** | A JSON boolean expression: `all` / `any` / `not`, `attr <op> value`, `group`, `employees`. It is data, not code, so it can be stored, versioned, rendered in English ("department is Engineering AND tenure ≥ 2"), and statically analysed (which inputs it reads). |
| **Employee snapshot** | What a selector sees for an employee on date D: the effective-dated stored attributes, **derived** facts computed for D (`tenureYears`, `isManager`, `directReports`), and group memberships active on D. |

All six rule types in the brief use the same mechanism:
- **Attribute, location, department and employment type:** `attr` predicates.
- **Tenure:** `tenureYears`.
- **Org chart:** `isManager` / `directReports`.
- **Groups:** `group`.
- **Manual:** an `override`-tier rule with an `employees` selector.

### Resolution: deterministic and explainable

`resolveEmployee(snapshot, catalog)` is a **pure function** in [`src/domain/resolver.ts`](src/domain/resolver.ts).

1. **Match.** Keep the rules whose window contains D and whose selector matches the snapshot.
2. **Exclude.** An `exclude` rule cancels `include`s for the same policy at the **same or lower tier**. Within a tier, deny wins. A manual override can still re-grant.
3. **Order.** Sort candidates by a **total order**: `tier` (override > rule > default), then `priority` (descending), then rule id (ascending, so the oldest rule wins).
4. **Decide by cardinality.**
   - `single`: the first candidate wins. If nothing matched, the slot default applies. Every other match is kept in `rejected`, with a human-readable reason such as *"Only one Pay schedule allowed; 'Dev is always paid weekly' is a manual override, which outranks an assignment rule"*.
   - `multi`: the union of surviving includes. Each policy records the deciding rule plus `alsoGrantedBy`.

Because the order is total, the result does not depend on load order (there's a test for this). A tie that falls through to the rule-id tie-breaker is flagged as `tieBroken`. When an admin saves a rule that creates a real tie for current employees, the save returns a warning.

The same function serves live reads, batch resolution, previews and reconciliation, so there is only one implementation of the business logic.

## 2. HLD: components and how a change flows

```mermaid
flowchart LR
  subgraph Clients
    UI[Admin UI · Vue :3000<br/>People · Groups · Rules · Onboard · Audit]
    SVC[Payroll / IT / LMS<br/>consumers]
  end
  subgraph API[Hono API :5000]
    R[Read routes<br/>resolve · explain · assignees]
    C[Command routes<br/>?dryRun=true for previews]
  end
  subgraph Core
    CMD[Commands<br/>validate · write · log · scope]
    REC[Reconciler<br/>recompute scope → diff]
    RES[[Resolver<br/>pure function]]
  end
  subgraph DB[(SQLite → Postgres)]
    IN[Effective-dated inputs<br/>employee_versions · group_memberships<br/>rules + rule_versions]
    MAT[assignments<br/>materialised 'today']
    AUD[change_log ·<br/>assignment_events]
  end
  JOB[Nightly job<br/>advance clock + full sweep]

  UI --> R & C
  R --> RES
  C --> CMD --> IN
  CMD --> AUD
  CMD --> REC --> RES
  RES --> IN
  REC --> MAT & AUD
  JOB --> REC
  MAT -. outbox / events .-> SVC
```

**A write (e.g. "Carla relocates to CA on 2027-02-01")** runs as one transaction:

1. **Command.** Validate the input, then split Carla's attribute version at the effective date. History before the date is never rewritten.
2. **Change log.** Append `{actor, entity, before, after, effective_date}`.
3. **Scope.** Work out who could be affected, using static analysis of the current rules:
   - An attribute change: only that employee, and only if some rule reads a changed key.
   - A `managerId` change: also the old and new manager, since `isManager` can flip.
   - A group change: the member, if any rule references the group.
   - A rule edit: the employees in an `employees` list if the selector is bounded by one, otherwise everyone.
4. **Reconcile.** Resolve the scope as of the system date, diff against `assignments`, and apply `added` / `removed` / `reattributed`. Each diff row becomes an `assignment_event` linked to the `change_log` row.
5. **Return the diff** to the caller. Downstream systems would consume the same events (via an outbox in production).

**Time-driven changes** (tenure thresholds, future-dated attribute changes, rules whose window opens) need no special bookkeeping. The **nightly job** advances the clock and runs a full recompute-and-diff. In the demo, "today" is pinned (shown read-only in the top bar) and the dashboard's **Fast-forward** button stands in for real days passing: it calls `POST /api/admin/clock`, which accepts any date.

**Why this stays correct:** `reconcile()` is idempotent recompute-and-diff. Scoping is purely an optimisation, so a full sweep (`POST /api/admin/reconcile`) can always repair drift, and it doubles as a drift alarm. A fuzz test runs 60 random changes through the scoped path and then asserts that the full sweep finds zero differences.

**Previews.** Every command takes `?dryRun=true`. A preview runs the real command inside a rolled-back transaction (`withRollback`), resolves before and after at the effective date, and returns the diff. Preview and commit share one code path, so they cannot disagree.

### Admin UX (the prototype UI covers each of these)

- **Initial setup.** Admins pick policies per slot and write rules in plain language. The selector renders as English, and a production version would use a form-based builder rather than JSON. Rules in a slot are shown in precedence order, so the order of the list *is* the conflict policy. Admins reorder rules instead of reasoning about numbers. Every save shows its impact first ("adds AWS to 4 people, removes it from 1"), plus a tie warning when two rules actually collide.
- **Onboarding.** The hire form shows every policy the new hire will get and why, grouped by slot, before the employee is created. It also shows knock-on effects, such as the manager now needing manager training.
- **Attribute changes.** Editing an attribute (relocation, department, manager) shows a diff of policies gained and lost on the effective date before saving. Future-dated changes are applied by the nightly job.
- **Explainability.** Each assigned policy shows the deciding rule and its condition. A "matched but did not apply" section answers "why *not* X?".

### Auditability: "why does X have Y as of Z?"

- **Re-derivation.** `GET /api/employees/:id/explain?date=Z&policyTypeId=…` re-derives the answer from effective-dated inputs. It returns the facts used, the deciding rule and version with its condition in English, the rejected alternatives with reasons, and the full event history. Each event shows *what changed when, caused by which change, made by whom*.
- **Change history.** Rules are immutable versions (`rule_versions`), and `change_log` stores before and after for every input change.

## 3. LLD

### Schema ([`src/db/schema.ts`](src/db/schema.ts))

| Table | Key columns | Notes |
|---|---|---|
| `policy_types` | `id`, `cardinality ∈ {single,multi}`, `default_policy_id` | |
| `policies` | `id`, `policy_type_id`, `name` | |
| `employees` | `id`, `name`, `hire_date` | Identity only |
| `employee_versions` | PK `(employee_id, valid_from)`, `valid_to`, `attributes JSON` | Effective-dated full snapshots, `[from,to)`. Index on `json_extract(attributes,'$.managerId')` for org-chart lookups |
| `groups`, `group_memberships` | PK `(group_id, employee_id, valid_from)`, `valid_to`; groups soft-delete via `deleted_at` | Effective-dated membership |
| `rules` | `id`, `current_version`, `deleted_at` | Identity plus soft delete |
| `rule_versions` | PK `(rule_id, version)`, `policy_id`, `tier`, `effect`, `priority`, `selector JSON`, `effective_from/to`, `recorded_at/by` | Immutable |
| `assignments` | PK `(employee_id, policy_type_id, policy_id)`, `rule_id`, `rule_version`, `assigned_since` | Materialised "today". Index on `policy_id` for reverse lookups |
| `change_log` | `id`, `at`, `actor`, `entity_type`, `entity_id`, `action`, `effective_date`, `before/after JSON` | Append-only |
| `assignment_events` | `id`, `as_of`, `employee_id`, `policy_type_id`, `policy_id`, `action ∈ {added,removed,reattributed}`, `rule_id/version`, `change_id → change_log` | Append-only |
| `users` | `id`, `username` (unique), `name`, `email`, `role`, `password_hash` | Salted scrypt hash, never the password |
| `login_failures` | PK `username` (lower-cased), `failures`, `last_failed_at`, `locked_until` | Lockout counter; deleted on a successful sign-in |
| `sessions` | PK `token_hash`, `user_id`, `created_at`, `expires_at`, `revoked_at` | SHA-256 of the Bearer token, never the token itself. Index on `expires_at` |

Single-slot cardinality is enforced by the resolver, which always emits at most one policy per single slot. In Postgres I would also add a partial unique index on `(employee_id, policy_type_id)` for single slots, via a denormalised `cardinality` column.

### API

All dates are `YYYY-MM-DD`. Every route that takes `date` defaults to the system date. Every write accepts `?dryRun=true`, which returns `{dryRun, date, diff, warnings}` and writes nothing. Write responses look like `{changeId, scope, assignments: {added, removed, reattributed, summary}, warnings}`. Every route except `POST /api/auth/login` needs `Authorization: Bearer <token>`. The signed-in user's email is recorded as the actor of every change; clients can't set it.

| Method & path | Request | Response |
|---|---|---|
| `POST /api/auth/login` | `{username, password}` | `{token, tokenType: "Bearer", expiresAt, expiresIn: 3600, user}`, 401 `invalid_credentials` with `attemptsLeft`, or 429 `account_locked` with `Retry-After` after 5 failures. No token needed |
| `GET /api/auth/session` | – | `{user, expiresAt}` for the token sent |
| `POST /api/auth/logout` | – | `{ok: true}`. The token stops working immediately |
| `GET /api/employees/:id/assignments?date=` | – | `{employeeId, date, snapshot, slots: [{policyTypeId, cardinality, policies: [{policyId, policyName, decidedBy: RuleRef, alsoGrantedBy}], rejected: [{…, reason}], tieBroken}]}` |
| `POST /api/resolve` | `{employeeIds?: string[], date?}` | `{date, results: EmployeeResolution[]}`. Omit ids for the whole company |
| `GET /api/employees/:id/explain?date=&policyTypeId=` | – | `{facts, explanation: [{policyTypeName, lines[]}], history: [event + cause]}` |
| `GET /api/employees?date=` | – | Employees employed on the date, with attributes, derived facts and groups |
| `GET /api/employees/:id` | – | Employee with all attribute versions and memberships |
| `POST /api/employees` | `{id, name, hireDate, attributes}` | 201 + write result. A dry run also returns `resolution` for the new hire |
| `PATCH /api/employees/:id` | `{effectiveDate, changes: {attr: value}}` | Write result / preview diff at the effective date |
| `POST /api/employees/:id/terminate` | `{terminationDate}` | Write result |
| `GET /api/rules` · `GET /api/rules/:id` | – | Current rules with English `condition` / one rule with `versions[]` |
| `POST /api/rules` | `{name, policyId, priority, selector, effectiveFrom, effectiveTo?, tier?, effect?}` | 201 `{ruleId, …write result}` |
| `PATCH /api/rules/:id` | Any subset of the fields above | New version, plus write result |
| `DELETE /api/rules/:id` | – | Write result (soft delete) |
| `GET /api/groups?date=` | – | Groups with members on the date, scheduled joins, and the rules that use each group |
| `POST /api/groups` · `PATCH /api/groups/:id` · `DELETE /api/groups/:id` | `{id, name}` · `{name}` · – | Create, rename, soft-delete. Delete is refused while a rule uses the group or it has current or scheduled members |
| `POST /api/groups/:id/members` | `{employeeId, effectiveDate}` | Write result (`?dryRun=true` previews) |
| `DELETE /api/groups/:id/members/:employeeId?date=` | – | Write result (`?dryRun=true` previews) |
| `GET /api/policy-types` | – | Slots with their policies |
| `GET /api/policies/:id/assignees` | – | Who holds this policy today (from the materialised table) |
| `GET /api/audit/changes?entityId=` | – | Change log |
| `GET /api/audit/assignments?employeeId=` or `?changeId=` | – | Assignment events joined to their cause. `changeId` returns every event one change caused (the UI's audit detail view) |
| `POST /api/admin/clock` | `{date}` | Simulates the nightly job: sets the clock and sweeps everyone |
| `POST /api/admin/reconcile` | – | Full sweep; a non-empty diff means drift |
| `GET /api/stats` | – | Headline counts for the dashboard |
| `GET /api/upcoming?days=90` | – | `[{date, causes[], diff}]`: what will change on its own (scheduled changes, rule windows, anniversaries) and when |

### Authentication

- **Sign-in.** `POST /api/auth/login` checks the password against a salted **scrypt** hash, using a constant-time comparison. It also hashes for unknown usernames, so timing doesn't reveal which usernames exist. On success it returns an **opaque random token** (32 bytes, base64url).
- **Lockout.**
  - After **5 failed sign-ins within 15 minutes**, the username is locked for **5 minutes**.
  - While locked, the API answers 429 `account_locked` with a `Retry-After` header, even for the right password. It doesn't check the password at all, so a locked account can't be used to keep guessing.
  - A successful sign-in resets the count, and so does the lock running out.
  - Usernames are matched case-insensitively. Unknown usernames are counted and locked the same way, so a lockout doesn't reveal which accounts exist.
  - The limits come from `MAX_FAILED_SIGN_INS` and `LOCKOUT_MINUTES`.
  - Trade-off: anyone who knows a username can keep that account locked. A production deployment would add per-IP throttling (at the gateway) and an admin unlock.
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

### Code layout

```
src/domain/     pure logic: types, selector (eval/describe/analyse), resolver, diff, dates
src/db/         schema, connection (+ withRollback), repo (bulk snapshot loading), seed
src/services/   commands (write path + previews), reconciler, forecast (upcoming changes), auth (passwords, sessions)
src/api/        Hono routes + presenters
src/index.ts    API server (127.0.0.1:5000)
test/           resolver unit tests, reconciliation integration and fuzz tests, auth and lockout

web/                       admin UI: Vite + Vue 3 (Composition API, <script setup>) + TypeScript, vue-router
  vite.config.ts           dev server on :3000, proxies /api → 127.0.0.1:5000
  src/api/                 typed client (one function per endpoint) + response types
  src/stores/              app state (today, people, counts, `version` bumped after every write) and the signed-in session (Bearer token, 60-minute expiry)
  src/composables/         toast, confirm dialog, theme
  src/lib/                 pure helpers: formatting, attribute options, the audit log's plain-English wording (unit-tested)
  src/components/          shared UI: dialog, diff list, policy slot card, avatar, icons, layout (sidebar, top bar)
  src/views/               one folder per page: dashboard, people, groups, rules, onboard, audit
```

The UI never builds HTML strings: generated sentences (the audit log) are returned as data by `lib/audit.ts` and rendered by a component, so Vue escapes everything. After any write a view calls `dataChanged()`, which refreshes shared state and bumps `store.version`; every open view watches it and reloads, so the sidebar counts, dashboard and lists stay in sync.

To add a new kind of rule input (e.g. `level`), just store the attribute. To add a new derived fact, compute it in `loadSnapshots`. To add a new slot or policy, insert rows. No resolver changes are needed.

## 4. Architecture choices and trade-offs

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

### Known limitations and next steps

- **Bitemporality.** Inputs are effective-dated (valid time). Rule edits are versioned, and the change log keeps before and after, but resolution always uses the *current* knowledge. Adding `recorded_at` filtering to all input tables would answer "what did we *think* on date Z?". Today, the `assignment_events` history answers that for anything that was materialised. Example from the sample data: R-005 changed from 3 to 2 years in 2023, so viewing Ben *as of* mid-2022 applies the 2-year version and shows Tenured PTO, while the audit trail correctly shows he got it on 2023-03-01.
- **Future changes overwrite.** An attribute change applies to every later version, so it overrides a different future-scheduled change to the same key. A production version would ask the user which to keep.
- **Out of scope:**
  - A form-based selector builder (the UI takes JSON).
  - Policy configuration content. Policy types and policies are a read-only catalogue here: they belong to the product teams that own them, and this engine only decides *who* gets which policy. Everything an HR admin manages has full create / read / update / delete in the UI: employees (Onboard, Change attributes, End employment), rules, and groups with their memberships.
  - Manager as an assignment (it's modelled as an attribute that feeds `isManager`).
  - Multi-tenancy.
  - Auth beyond the basics:
    - one built-in admin user, with no roles or permissions
    - lockout is per username only, with no per-IP throttling
    - no refresh or sliding sessions: you sign in again after 60 minutes
    - plain HTTP locally, so production needs TLS
  - Async reconciliation via an outbox (it runs synchronously in the request here).
