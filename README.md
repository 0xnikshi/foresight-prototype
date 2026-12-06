# Foresight: Policy Assignment Engine

**Author:** Nikhil Shinde · **Demo video:** _<link>_ · **Development recording:** _<link>_

A prototype that decides which policies (pay and work schedules, PTO, sick and parental leave, overtime and clock-in locations, benefits, app access, trainings, …) apply to which employees on any date. It explains every decision and stays correct as people, rules and time change.

Built with TypeScript throughout: a [Hono](https://hono.dev) + SQLite (`better-sqlite3`) + Zod API, and a [Vue 3](https://vuejs.org) + Vite admin UI. Tests use Vitest.

## Run it

Requires Node 20.19 or newer (`nvm use` picks it up from `.nvmrc`). On an older Node, `npm install` and the `dev`/`start` scripts stop straight away with a message saying so.

```bash
npm install     # installs the API and, via postinstall, the UI in web/
npm run dev     # API on :5000 and UI on :3000, both with hot reload
```

Two servers start side by side:

| | URL | What |
|---|---|---|
| **UI** | **http://localhost:3000** | Vue admin app (Vite dev server). It proxies `/api` to the API, so the browser only talks to one origin. |
| **API** | **http://127.0.0.1:5000/api** | Hono + SQLite. JSON only. |

Sign in with **`admin` / `foresight@123`**. The API checks the password and issues a Bearer token valid for **60 minutes**; every other `/api` route requires it (see [Appendix B](docs/appendix.md#b-authentication-and-sign-in-protection)). The sun/moon button in the header switches between light and dark themes. `npm start` runs the same pair without file watching; `npm run dev:api` / `npm run dev:web` start one side only.

> **macOS note:** the AirPlay Receiver listens on port 5000, and `localhost:5000` can resolve to it (you'd get a 403). The API therefore binds `127.0.0.1:5000` explicitly and the UI proxies to that address. Use `127.0.0.1`, not `localhost`, when calling the API directly, or set `PORT` (and `API_URL` for the UI) to move it.

Each API start seeds a fresh in-memory sample company: **6 employees with seven years of history** (12 policy types, 45 rules), with the system date pinned to **2026-12-05** so the demo is reproducible. The seed doesn't insert rows directly. It *replays* the company's life from its founding on 2019-03-01 through the real commands, running the nightly job on every date where something changed on its own, and stamps the audit trail with the historical dates. Set `DB_PATH=foresight.db` to persist data and `CLOCK=YYYY-MM-DD` to change the start date.

```bash
npm test          # 109 API tests (drift fuzz test, forecast check, seeded history, schedules/parental/clock-in, coverage check, auth, lockout, per-IP throttling, unlock) + 38 UI tests (audit wording, readable change details, rule builder, coverage wording)
npm run typecheck # tsc for the API, vue-tsc for the UI
npm run build     # production build of the UI into web/dist
```

### The sample company

| Person | Story | Shows today |
|---|---|---|
| **Ava Chen** (E-001), CEO, CA | Founded the company in 2019. Became a manager when Ben joined. Enhanced 401(k) at 5 years (2024). | Executive unlimited PTO outranks Tenured PTO |
| **Ben Okafor** (E-002), VP Eng | First engineer (2020, NY). Became a manager when Dev joined, moved to CA (2022), got Tenured PTO from a rule edit (2023), promoted to VP. | Many attribute versions; on-call joined and left |
| **Carla Diaz** (E-003), Eng, NY | Joined as a contractor (Dec 2024), converted to full-time (Jul 2025), parental leave at 1 year (Dec 2025). | NY commuter benefit; 2-year anniversary on Dec 20 |
| **Dev Patel** (E-004), Eng contractor, CA | Contractor since 2022 on weekly pay by contract. Security champion since 2025. | Manual override, contractor exclusions (no Google, no work schedule), AWS granted by two rules |
| **Emma Schmidt** (E-005), Sales | Hired in London (2021), moved to Berlin (2023), promoted (2024). | International rules (DE holidays, EU PTO); UK parental leave swapped for German |
| **Hector Ruiz** (E-006), Ops, CA, hourly | Part-time mornings (2023), full-time 4×10 warehouse schedule (2024), Tenured PTO at 2 years (2025). | CA daily overtime; clocks in by mobile app or the Oakland kiosk; move to TX scheduled for Jan 15 |

Rules arrive in waves as the company grows. R-005 (Tenured PTO) was edited from 3 to 2 years on 2023-03-01, R-036 (home-office stipend) ran from April 2020 to April 2022, and R-037 grants US parental leave on each employee's first anniversary.

### Things to try in the sample data

| Scenario | How |
|---|---|
| Why does Hector get the CA shift policy rather than the US one? | People → Hector → Shift & overtime → "1 rule matched but did not apply" |
| Tenure threshold | Dashboard → Upcoming changes → **Fast-forward to Dec 20, 2026**. Carla reaches 2 years and moves to Tenured PTO. |
| Future-dated relocation | Keep fast-forwarding to Jan 15, 2027. Hector's CA→TX move (entered by HR on Nov 20) swaps CA daily overtime for US weekly overtime, moves his clock-in kiosk from Oakland to Austin, and drops CA sick leave and CA trainings. |
| Manual override | Dev (contractor) matches "contractors paid monthly", but a manual override pays him weekly. |
| History | People → Carla → **Policies as of** `2025-03-01` (contractor: no PTO, no Google) vs today. Audit log goes back to 2019: Ben's Tenured PTO was caused by rule R-005 v2, and the nightly job removed the home-office stipend on 2022-04-01. |
| Exclusion | Contractors match "everyone gets Google Workspace", and an exclude rule removes it. Another exclude rule removes the default work schedule ("contractors set their own hours"). |
| Write a rule without JSON | Rules → New rule: pick **Country is** United Kingdom + Germany, switch the match to **any**, and add **Tenure (years) at least 2**. It reads back in English; **Preview impact** shows who gains it. **Edit as JSON** shows the selector it built. |
| Preview an attribute change | People → Carla → *Change attributes…* → `state = CA` → **Preview** |
| Onboarding preview | Onboard → **Preview policies**. Shows every policy and its reason before the employee exists, plus knock-on effects (the manager may become a manager). |
| Rule impact preview | Rules → edit any rule → **Preview impact** (who gains or loses what, plus tie warnings) |
| Audit | Audit log tab, or `GET /api/employees/E-003/explain?date=2026-12-05` |
| Coverage gap | Onboard someone with **country = India** → **Preview policies** warns they'll have no Holiday calendar (no rule, no default), and **Create employee** asks before saving. Once hired, the dashboard's **Coverage** card keeps flagging it. Relocating Emma to India warns the same way in **Change attributes**, and deleting **R-010** (US holiday calendar) on Rules warns that 5 people would have none. Rules → new rule *Country is India* → Indian Public Holidays clears it. Dev's missing work schedule is listed as "left out on purpose", not a gap. |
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

> **Design doc** (§1–§4, five pages). The [appendix](docs/appendix.md) has the full API reference, authentication, code layout and the longer trade-off notes.

## 1. Model

| Concept | What it is |
|---|---|
| **Policy type** (slot) | Where policies go, with a **cardinality**: `single` (pay schedule, work schedule, one per time-off category: vacation, sick, parental) or `multi` (apps, trainings, benefits, clock-in locations), an optional **default**, and `required` if everyone needs one. |
| **Policy** | An option within a slot ("Tenured PTO, 20 days"), configured by its feature team. |
| **Rule** | *Who* (a selector) gets *what* (a policy), with `tier` (rule / override), `effect` (include / exclude), `priority` and a window `[from, to)`. Versioned. |
| **Selector** | JSON boolean expression (`all` / `any` / `not`, `attr <op> value`, `group`, `employees`): data, so it is stored, versioned, shown in English and analysed. |
| **Snapshot** | What a selector sees on date D: attributes, **derived** facts (`tenureYears`, `isManager`, `directReports`) and groups. |

Every basis in the brief uses the same mechanism. Location, department and employment type are `attr` predicates; tenure is `tenureYears`; the org chart is `isManager` / `directReports`; groups are `group`; manual assignment is an `override` rule with an `employees` selector.

### Resolution: deterministic and explainable

`resolveEmployee(snapshot, catalog)` in [`resolver.ts`](src/domain/resolver.ts) is a **pure function**. Live reads, batch resolution, previews and reconciliation all use it, so the business logic exists once.

1. **Match** the rules whose window contains D and whose selector matches.
2. **Exclude.** An `exclude` cancels `include`s of the same policy at the same or lower tier: deny wins within a tier, and a manual override can still grant.
3. **Order** candidates by a **total order**: tier (override > rule > default), then priority (descending), then rule id (ascending).
4. **Decide by cardinality.** `single` takes the first candidate (or the slot default) and keeps every other match in `rejected` with a reason (*"Only one Pay schedule allowed; … a manual override outranks an assignment rule"*). `multi` takes the union, recording the deciding rule and `alsoGrantedBy`.

Because the order is total, results don't depend on load order (tested). A tie settled by rule id is flagged `tieBroken`, and saving a rule that creates one warns.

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

**A write** ("Carla relocates to CA on 2027-02-01") runs as one transaction:

1. **Command.** Validate, then split Carla's attribute version at the effective date. History before it is never rewritten.
2. **Change log.** Append `{actor, entity, before, after, effective_date}`.
3. **Scope.** Static analysis of the rules finds who could be affected: the employee if a rule reads a changed key (plus the old and new manager for `managerId`), the member if a rule uses the group, and for a rule edit its `employees` list, or else everyone.
4. **Reconcile.** Resolve the scope as of today, diff against `assignments`, apply `added` / `removed` / `reattributed`, log each as an `assignment_event` linked to the change, and return the diff (downstream systems would get the same events through an outbox).

**Time-driven changes** (tenure thresholds, future-dated edits, rule windows) need no bookkeeping: the **nightly job** advances the clock and recomputes.

**Why it stays correct.** `reconcile()` is an idempotent recompute-and-diff, so scoping is only an optimisation: a full sweep repairs any drift, and a fuzz test checks that 60 random scoped changes leave it nothing to fix. **Previews** (`?dryRun=true`) run the real command in a rolled-back transaction, so preview and commit can't disagree.

### Admin UX

- **Writing rules.** A form builds the condition (*all* or *any* of rows like `Tenure at least 2 years`) from known values, groups and people, with a live English preview. JSON is an advanced toggle.
- **Precedence you can see.** Rules are listed per slot in precedence order, so the list *is* the conflict policy. Every save or delete previews who gains and loses what, and warns about real ties and anyone left without a required policy on any date until it takes effect.
- **Onboarding and attribute changes.** Before a hire is saved, the form shows every policy they'll get and why, any required slot they'd miss, now or later ("Priya will have no Holiday calendar"), and knock-on effects for others. A relocation, department or group change, or termination previews what's gained and lost, gaps included.
- **Explainability.** Each policy shows its deciding rule, and "matched but did not apply" answers "why *not* X?".

### Initial setup (steps 3–4 built; 1–2 seeded here)

1. **Catalogue.** Enable policy types from templates, each with its cardinality and a default where everyone needs one (pay schedule).
2. **People.** Import employees from the HRIS or a CSV; add groups for what the data lacks (on-call).
3. **Rules, broad to narrow.** Company-wide rules first, then exceptions as higher-priority rules, exclusions or overrides, each previewed.
4. **Review, then go live.** The dashboard's **coverage check** flags anyone missing a `required` slot (no rule, no default); then sync to payroll and IT.

### Auditability: "why does X have Y as of Z?"

`GET /api/employees/:id/explain?date=Z` re-derives the answer from the effective-dated inputs: the facts used, the deciding rule version in English, rejected alternatives with reasons, and the event history (what changed, when, caused by which change, by whom). Rule versions are immutable; `change_log` keeps before and after for every input change.

## 3. LLD

### Schema ([`src/db/schema.ts`](src/db/schema.ts))

```
policy_types       id, cardinality (single | multi), default_policy_id, required
policies           id, policy_type_id, name, description
employees          id, name, hire_date
employee_versions  PK (employee_id, valid_from), valid_to, attributes JSON
group_memberships  PK (group_id, employee_id, valid_from), valid_to
groups             id, name, description, deleted_at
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

Effective ranges are half-open `[from, to)`. `employee_versions` holds full snapshots, indexed on `managerId` for org-chart lookups. `rule_versions` are immutable. `assignments` is the materialised "today", indexed on `policy_id` for reverse lookups. `change_log` and `assignment_events` are append-only. The resolver enforces single-slot cardinality; Postgres would add a partial unique index on `(employee_id, policy_type_id)` for single slots. The auth tables are in [Appendix B](docs/appendix.md#b-authentication-and-sign-in-protection).

### API

Every write accepts `?dryRun=true` (returns `{dryRun, date, diff, warnings}`, writes nothing) and otherwise returns `{changeId, scope, assignments: {added, removed, reattributed, summary}, warnings}`. Dates are `YYYY-MM-DD` and default to today. Core endpoints are below; all 34 are in [Appendix A](docs/appendix.md#a-api-reference).

```
GET    /api/employees/:id/assignments?date= → resolved slots, with reasons
POST   /api/resolve {employeeIds?, date?} → {date, results[]}
GET    /api/employees/:id/explain?date= → {facts, explanation, history}
POST   /api/employees {id, name, hireDate, attributes} → write result
PATCH  /api/employees/:id {effectiveDate, changes} → write result
POST   /api/rules {name, policyId, selector, priority, …} → write result
PATCH  /api/rules/:id {any subset} → new version + write result
POST   /api/groups/:id/members {employeeId, effectiveDate} → write result
GET    /api/audit/assignments?changeId= → events with their cause
POST   /api/admin/clock {date} → nightly job for that date
POST   /api/admin/reconcile → full sweep (any diff = drift)
```

**Auth.** Every route except sign-in needs a 60-minute Bearer token, and the signed-in user is the actor on every change ([Appendix B](docs/appendix.md#b-authentication-and-sign-in-protection)). Code layout and extension points: [Appendix C](docs/appendix.md#c-code-layout-and-extension-points).

## 4. Architecture choices and trade-offs

- **Effective-dated inputs, computed outputs.** History lives in the inputs and resolution is computed for any date, so a retroactive rule change never means rewriting an output timeline.
- **Materialise only "today"** (`assignments`) for reverse lookups and change events; keeping it right is a self-healing recompute-and-diff.
- **Postgres in production** (SQLite here for one-command startup): JSONB, `company_id` with row-level security, and an **outbox** so a worker reconciles asynchronously and publishes events to Payroll, IT and LMS.
- **Scale.** Reads dominate. A company-wide rule edit at 10k employees × hundreds of rules is seconds in a worker, partitionable by company; indexing rules by the inputs they read (`inputsOf`) cuts it further.
- **Explicit priority over "most specific wins".** Specificity gets ambiguous fast (is "CA" more specific than "Engineering"?); an ordered list per slot is what admins can reason about.
- **Deny wins within a tier**, as in IAM ("contractors never get Google Workspace"), while a manual override can still grant.

### Known limitations

- **Bitemporality.** Resolution uses current knowledge; filtering inputs by `recorded_at` would answer "what did we *think* on date Z?".
- **Future changes overwrite.** An attribute change overrides a different future-scheduled change to the same key.
- **Out of scope:** policy configuration and employee import (setup steps 1 and 2), manager as an assignment (it's an attribute here), multi-tenancy, async reconciliation, and auth beyond the basics. Details are in [Appendix D](docs/appendix.md#d-trade-offs-and-limitations-in-full).
