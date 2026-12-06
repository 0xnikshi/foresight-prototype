<h1 align="center">Foresight</h1>

<p align="center">
  <b>A policy assignment engine for HR platforms.</b><br>
  Which policies apply to which employees on any date: explained, previewed, and kept correct as people, rules and time change.
</p>

<p align="center">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white">
  <img alt="Hono" src="https://img.shields.io/badge/Hono-API-E36002?logo=hono&logoColor=white">
  <img alt="Vue 3" src="https://img.shields.io/badge/Vue-3-4FC08D?logo=vuedotjs&logoColor=white">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-003B57?logo=sqlite&logoColor=white">
  <img alt="Tests: 112 API + 38 UI" src="https://img.shields.io/badge/tests-112%20API%20%2B%2038%20UI-6E9F18?logo=vitest&logoColor=white">
</p>

<p align="center">
  <b>Author:</b> Nikhil Shinde<br>
  <b>Demo video:</b> <a href="https://drive.google.com/file/d/1ksmmWOBZyqxF7PWjdRkPc6jwokhr5HJ5/view?usp=sharing">3-minute overview</a> · <a href="https://drive.google.com/file/d/1buUHh_WhsSZTMdLtdif3P7diF9Sw9PgI/view?usp=sharing">full walkthrough (7 min)</a><br>
  <b>Development recording:</b> <a href="https://drive.google.com/file/d/1INRAlJUyDTIzeACiy0umIsmU5FTz87cf/view?usp=sharing">replay of the full AI-assisted session (4.5 min)</a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#a-5-minute-tour">Tour</a> ·
  <a href="#design-doc">Design doc</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/appendix.md#a-api-reference">API reference</a> ·
  <a href="postman/Foresight.postman_collection.json">Postman</a>
</p>

<p align="center">
  <img src="docs/images/dashboard.png" width="49%" alt="Dashboard: coverage check, upcoming date-driven changes and recent assignment changes">
  <img src="docs/images/employee.png" width="49%" alt="Employee profile: each policy with the rule that decided it, and the rule that matched but didn't apply, with the reason">
</p>
<p align="center"><sub><b>Dashboard</b>: coverage check and upcoming changes · <b>Employee</b>: every policy with the rule that decided it, and why the runner-up lost</sub></p>

<br>

## Quick start

```bash
nvm use        # Node 22 (any Node ≥ 20.19 works; older versions stop with a clear message)
npm install    # installs the API and the web UI
npm run dev    # API on :5000 and UI on :3000, with hot reload
```

| | |
|---|---|
| **Open** | http://localhost:3000 |
| **Sign in** | `admin` / `foresight@123` |
| **API** | http://127.0.0.1:5000/api (Bearer token, 60-minute sessions) |
| **Test** | `npm test` (112 API + 38 UI tests) · `npm run typecheck` |

Every start seeds a fresh sample company: **6 employees, 7 years of history, 45 rules**, with today pinned to **Dec 5, 2026** so each run is reproducible.

> [!NOTE]
> On macOS, AirPlay can answer on `localhost:5000`. The API binds `127.0.0.1:5000`, so use that address when calling it directly.

<details>
<summary><b>More options</b></summary>

| Command or variable | Effect |
|---|---|
| `npm start` | Same pair, without file watching |
| `npm run dev:api` · `npm run dev:web` | Start one side only |
| `npm run build` | Production build of the UI into `web/dist` |
| `DB_PATH=foresight.db` | Keep data between restarts (default: in memory) |
| `CLOCK=YYYY-MM-DD` | Start on another date |
| `PORT` · `API_URL` | Move the API, and point the UI at it |

The seed doesn't insert rows. It **replays** the company from its founding on 2019-03-01 through the real commands, running the nightly job on every date where something changes, so the audit trail is exactly what the product would have produced.

</details>

<br>

## A 5-minute tour

| # | Try | Where |
|:-:|---|---|
| 1 | **Why this policy, and not that one?** | People → Hector → Shift & overtime → *1 matched but didn't apply* |
| 2 | **Override and exclusion** | People → Dev: a manual override pays weekly; contractors lose Google Workspace |
| 3 | **Any date** | People → Carla → *Policies as of* `2025-03-01` (still a contractor) |
| 4 | **Preview a change** | Carla → *Change attributes* → state CA → **Preview** |
| 5 | **Time-driven change** | Dashboard → Upcoming changes → **Fast-forward to Dec 20** (Carla reaches 2 years) |
| 6 | **Catch a coverage gap** | Onboard → country India → **Preview policies** (no holiday calendar) |
| 7 | **Fix it without JSON** | Rules → New rule → *Country is India* → Indian Public Holidays → **Preview impact** |
| 8 | **Audit a change** | Audit log → **View** |

<details>
<summary><b>The sample company</b> (6 people, 2019–2026)</summary>

| Person | Role | What it shows |
|---|---|---|
| **Ava Chen** · E-001 | CEO, CA | Executive unlimited PTO outranks Tenured PTO; enhanced 401(k) at 5 years |
| **Ben Okafor** · E-002 | VP Engineering, CA | Many attribute versions: NY to CA, promotions; Tenured PTO from a rule edit |
| **Carla Diaz** · E-003 | Engineer, NY | Contractor to full-time; parental leave at 1 year; 2-year anniversary on Dec 20 |
| **Dev Patel** · E-004 | Contract engineer, CA | Manual override; contractor exclusions; AWS granted by two rules |
| **Emma Schmidt** · E-005 | Sales, DE | International rules: London to Berlin swaps holidays and parental leave |
| **Hector Ruiz** · E-006 | Warehouse, hourly, CA | CA daily overtime; clock-in kiosk; move to TX scheduled for Jan 15 |

</details>

<details>
<summary><b>More scenarios</b></summary>

| Scenario | Where |
|---|---|
| **Future-dated move** | Fast-forward to Jan 15, 2027: Hector's CA→TX move swaps overtime rules, kiosk, sick leave and trainings |
| **History** | Audit log back to 2019: Ben's Tenured PTO was caused by rule R-005 v2; the home-office stipend ended on 2022-04-01 |
| **Rule impact** | Rules → edit any rule → **Preview impact**: who gains or loses what, and tie warnings |
| **Company-wide gap** | Rules → delete R-010 (US holidays) → the preview warns that 5 people would have none |

</details>

<details>
<summary><b>From the command line</b> (curl and Postman)</summary>

```bash
TOKEN=$(curl -s -X POST 127.0.0.1:5000/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"foresight@123"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
AUTH="Authorization: Bearer $TOKEN"

# Hector's policies today, and why he gets the CA shift policy
curl -H "$AUTH" "127.0.0.1:5000/api/employees/E-006/assignments"
curl -H "$AUTH" "127.0.0.1:5000/api/employees/E-006/explain?policyTypeId=shift_policy"

# Preview moving Carla to CA on Feb 1 (writes nothing)
curl -H "$AUTH" -X PATCH "127.0.0.1:5000/api/employees/E-003?dryRun=true" \
  -H 'content-type: application/json' \
  -d '{"effectiveDate":"2027-02-01","changes":{"state":"CA"}}'
```

Every endpoint is also in the Postman collection [`postman/Foresight.postman_collection.json`](postman/Foresight.postman_collection.json). It signs in for you, and **Run collection** walks the whole API with tests on every request.

</details>


<br>

---

<br>

# Design doc

> **In short.** Inputs are effective-dated. Resolution is one pure function. Only today's assignments are stored. Every write is *command → scope → reconcile* in one transaction. Previews run the real command and roll it back.

[ARCHITECTURE.md](ARCHITECTURE.md) draws every flow; the [appendix](docs/appendix.md) has the full API, auth details, code layout and trade-offs.

<br>

## 1. Model

| Concept | What it is |
|---|---|
| **Policy type** | A slot: `single` (pay schedule, each time-off category) or `multi` (apps, trainings, benefits). Optional **default**; can be **required**. |
| **Policy** | One option in a slot, e.g. *Tenured PTO, 20 days*. |
| **Rule** | Versioned. *Who* (selector) gets *what* (policy), with a **tier** (rule or override), **effect** (include or exclude), **priority** and window `[from, to)`. |
| **Selector** | JSON boolean expression: `all` / `any` / `not`, `attr <op> value`, `group`, `employees`. Shown in English. |
| **Snapshot** | What a selector sees on a date: attributes, derived `tenureYears` / `isManager` / `directReports`, and groups. |

**Every assignment basis in the brief is a selector:** location, department and employment type are `attr` predicates; tenure and org chart are derived facts; groups use `group`; manual assignment is an `override` rule naming `employees`.

### Resolution: deterministic and explainable

[`resolveEmployee(snapshot, catalog)`](src/domain/resolver.ts) is a **pure function** shared by reads, previews and reconciliation.

1. **Match** rules whose window contains the date and whose selector matches.
2. **Exclude.** An exclude cancels includes of the same policy at the same or lower tier: deny wins within a tier, an override can still grant.
3. **Order** totally: tier (override › rule › default), then priority, then rule id. Ties settled by id are flagged.
4. **Decide by cardinality.** `single` takes the first candidate or the default; `multi` takes the union. Every loser keeps its reason.

<br>

## 2. HLD: components and how a change flows

![System overview: the Admin UI calls the Hono API; commands write effective-dated inputs and the change log, then the reconciler resolves the affected people with the pure resolver and records the diff as assignment events](docs/diagrams/system-overview.svg)

### A write, end to end

*Carla moves to CA on 2027-02-01*: one transaction ([sequence diagram](ARCHITECTURE.md#4-the-write-path)).

1. **Command.** Validate, split her attribute version at the date (history is never rewritten), log `{actor, before, after, effectiveDate}`.
2. **Scope.** Static analysis of selectors: only Carla, and only if some rule reads `state`.
3. **Reconcile.** Resolve the scope as of today, diff against stored assignments, apply, and record each change as an event linked to the change.

### Why it stays correct

- **Self-healing.** Reconcile is an idempotent recompute-and-diff, so scoping is only an optimisation; a full sweep repairs any drift.
- **Honest previews.** `?dryRun=true` runs the real command and rolls it back, so preview and save can't disagree.
- **No timers.** Tenure, future edits and rule windows are just dates; a nightly job advances the clock and recomputes.

### Admin UX and auditability

- **Rules without JSON:** a form builder with a live English read-back; JSON is an advanced toggle.
- **Conflicts made visible:** rules listed per slot in precedence order; ties are warned on save.
- **Impact before saving:** every write previews who gains and loses what, plus coverage gaps from today on.
- **"Why does X have Y as of Z?"** `GET /api/employees/:id/explain?date=Z` returns the facts, deciding rule version, rejected rules and the change history with causes. Rule versions, `change_log` and `assignment_events` are append-only.
- **Initial setup:** ① policy types and defaults → ② people and groups → ③ rules, broad to narrow, previewing each → ④ coverage check, then go live.

<br>

## 3. LLD

### Schema ([`src/db/schema.ts`](src/db/schema.ts))

```
policy_types       id, cardinality (single | multi), default_policy_id, required
policies           id, policy_type_id, name, description
employees          id, name, hire_date
employee_versions  PK (employee_id, valid_from), valid_to, attributes JSON
groups             id, name, description, deleted_at
group_memberships  PK (group_id, employee_id, valid_from), valid_to
rules              id, current_version, deleted_at
rule_versions      PK (rule_id, version), policy_id, tier, effect, priority,
                   selector JSON, effective_from/to, recorded_at/by
assignments        PK (employee_id, policy_type_id, policy_id),
                   rule_id, rule_version, assigned_since
change_log         id, at, actor, entity_type, entity_id, action,
                   effective_date, before JSON, after JSON
assignment_events  id, as_of, employee_id, policy_type_id, policy_id,
                   action, rule_id/version, change_id → change_log
```

Ranges are half-open `[from, to)`. `assignments` is the materialised *today*, indexed by `policy_id`. Cardinality is enforced by the resolver (Postgres would add a partial unique index).

### API

Core endpoints, all under `/api`; the full 34 are in [Appendix A](docs/appendix.md#a-api-reference). Dates are `YYYY-MM-DD` (default today); every route except sign-in needs a Bearer token.

| Endpoint | Request | Response |
|---|---|---|
| `GET /employees/:id/assignments` | `?date=` | Slots with deciding and rejected rules |
| `GET /employees/:id/explain` | `?date=&policyTypeId=` | Facts, explanation, history |
| `POST /resolve` | `{employeeIds?, date?}` | `{date, results[]}` |
| `POST /employees` | `{id, name, hireDate, attributes}` | Write result (201) |
| `PATCH /employees/:id` | `{effectiveDate, changes}` | Write result |
| `POST /rules` | `{name, policyId, selector, priority, …}` | Write result + `ruleId` (201) |
| `PATCH /rules/:id` | Any rule fields | Write result (new version) |
| `GET /audit/assignments` | `?changeId=` or `?employeeId=` | Events with causes |
| `POST /admin/clock` | `{date}` | Nightly job result |
| `POST /admin/reconcile` | | Full sweep; any diff is drift |

**Write result:** `{changeId, scope, assignments: {added, removed, reattributed}, warnings}`. Add `?dryRun=true` to any write for a preview: `{dryRun, date, diff, warnings}`.

<br>

## 4. Architecture choices and trade-offs

- **Effective-dated inputs, computed outputs:** a retroactive rule change never rewrites an output timeline.
- **Store only today's assignments:** enough for reverse lookups and events; kept right by recompute-and-diff.
- **Explicit priority, not "most specific wins":** specificity is ambiguous; an ordered list is easy to reason about.
- **Deny wins within a tier:** as in IAM, while a manual override can still grant.
- **SQLite now, Postgres in production:** JSONB, `company_id` with row-level security, and an outbox so a worker reconciles and notifies Payroll, IT and LMS.
- **Scale:** reads dominate; a company-wide edit at 10k employees runs in seconds in a worker, partitioned by company.

### Known limitations

- **Not bitemporal:** "what did we *think* on date Z?" needs filtering inputs by `recorded_at`.
- **Future changes overwrite** a different future-scheduled change to the same attribute.
- **Out of scope:** policy configuration, employee import, multi-tenancy, async reconcile ([Appendix D](docs/appendix.md#d-trade-offs-and-limitations-in-full)).
