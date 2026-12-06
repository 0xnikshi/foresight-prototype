<h1 align="center">Foresight architecture</h1>

<p align="center">
  How the policy-assignment engine is put together: the system, its data, and each flow, as diagrams.<br>
  <a href="README.md">README</a> · <a href="README.md#design-doc">Design doc</a> · <a href="docs/appendix.md">Appendix</a>
</p>

The [design doc](README.md#design-doc) gives the reasoning and trade-offs, and the [appendix](docs/appendix.md) has the full API, auth and code layout. This document shows how the pieces fit and how each flow runs.

| # | Section | What it covers |
|---|---|---|
| 1 | [System overview](#1-system-overview) | Layers, components and where their code lives |
| 2 | [Data model](#2-data-model) | Effective-dated inputs, the materialised output, the audit trail |
| 3 | [Resolution](#3-resolution-one-pure-function) | The pure function that decides every policy |
| 4 | [The write path](#4-the-write-path) | Preview, save, scope, reconcile |
| 5 | [Previews and coverage](#5-previews-and-coverage-checks) | Dry runs and the dates a coverage check covers |
| 6 | [Time-driven changes](#6-time-driven-changes) | The nightly sweep and the forecast |
| 7 | [Auditability](#7-auditability-why-does-x-have-y-as-of-z) | “Why does X have Y as of Z?” |
| 8 | [Why it stays correct](#8-why-it-stays-correct) | The guarantees, and how each is enforced |
| 9 | [Prototype to production](#9-from-prototype-to-production) | Postgres, outbox, scale |

## 1. System overview

<p align="center">
  <img src="docs/diagrams/system-overview.svg" alt="System overview: Admin UI, API, core services and storage">
  <br>
  <sub><i>Figure 1. System overview. Solid arrows are calls and writes; the dashed arrow is a read.</i></sub>
</p>

| Layer | Code | Responsibility |
|---|---|---|
| **Admin UI** | [`web/src`](web/src) | Vue 3 single-page app. Every write is previewed (`?dryRun=true`) before it is saved. |
| **API** | [`src/api/app.ts`](src/api/app.ts) | Hono routes with Zod validation and Bearer-token auth. Read routes resolve; command routes call commands. |
| **Resolver** | [`src/domain/resolver.ts`](src/domain/resolver.ts) | `resolveEmployee(snapshot, catalog)`: a pure function with no I/O, and the only place the precedence logic lives. |
| **Selectors** | [`src/domain/selector.ts`](src/domain/selector.ts) | Evaluate, describe in English, and statically analyse (`inputsOf`) the JSON conditions. |
| **Commands** | [`src/services/commands.ts`](src/services/commands.ts) | Validate, write effective-dated rows, append to `change_log`, work out who is affected, reconcile. Also the previews. |
| **Reconciler** | [`src/services/reconciler.ts`](src/services/reconciler.ts) | Recompute the scope as of today, diff against `assignments`, apply, and record `assignment_events`. |
| **Coverage, forecast** | [`coverage.ts`](src/services/coverage.ts), [`forecast.ts`](src/services/forecast.ts) | Required-slot gaps; every future date on which something changes on its own. |
| **Storage** | [`src/db`](src/db) | SQLite through `better-sqlite3` (Postgres in production): schema, repository queries, seed. |

The whole stack is synchronous and runs in one process: each command is a single SQLite transaction, so a write and its reconciliation commit or roll back together.

## 2. Data model

<p align="center">
  <img src="docs/diagrams/data-model.svg" alt="Entity relationships">
  <br>
  <sub><i>Figure 2. Data model. <code>assignments</code> and <code>assignment_events</code> are derived from the effective-dated inputs.</i></sub>
</p>

- **Inputs are effective-dated** with half-open ranges `[valid_from, valid_to)`. An attribute change splits the version covering its date; earlier history is never rewritten.
- **Rule versions are immutable.** An edit adds version *n + 1* and moves `rules.current_version`; old versions stay for the audit trail.
- **`assignments` is derived.** It is the materialised answer for *today*, kept for reverse lookups ("who has policy P?") and for change events. It can be rebuilt from the inputs at any time.
- **`change_log` and `assignment_events` are append-only.** Every assignment event points at the change that caused it.

Column-level schema: [README §3](README.md#schema-srcdbschemats) and [`src/db/schema.ts`](src/db/schema.ts).

## 3. Resolution: one pure function

<p align="center">
  <img src="docs/diagrams/resolution.svg" alt="Resolution pipeline: match, exclude, order, decide">
  <br>
  <sub><i>Figure 3. Resolving one slot for one employee on date D.</i></sub>
</p>

Reads, batch resolution, previews, reconciliation, coverage and forecasting all call this one function, so the rules can't drift between them.

- **Deterministic.** The order is total (tier, then priority, then rule id), so the result doesn't depend on load order; a test resolves the same tied rules in both orders.
- **Explainable.** Every outcome carries the rule *and version* that decided it, and every loser carries a reason. "Why does Hector get the CA shift policy rather than the US one?" is answered by data the resolver already returned, not by re-running logic in the UI.
- **One mechanism for every basis.** Location, department and employment type are `attr` predicates; tenure, manager status and direct reports are derived facts; groups are `group`; a manual assignment is an `override` rule with an `employees` selector.

## 4. The write path

<p align="center">
  <img src="docs/diagrams/write-path.svg" alt="Sequence: previewing and saving an attribute change">
  <br>
  <sub><i>Figure 4. Previewing, then saving, Carla’s move to CA on 2027-02-01.</i></sub>
</p>

A command never decides assignments itself. It changes inputs, then hands a **scope** (who could be affected) to the reconciler. The scope comes from static analysis of the rules' selectors (`inputsOf`):

| Change | Scope recomputed |
|---|---|
| Hire | the new employee and their manager (who may become a manager) |
| Attribute change | the employee, if any rule reads a changed key; plus the old and new manager when `managerId` changes |
| Termination | the employee and their manager |
| Group membership added or ended | the member, if any rule uses the group; otherwise no one |
| Rule created, edited or deleted | the people in an `employees` list (old and new selector), otherwise everyone |
| Group created, renamed or deleted | no one (deleting is refused while rules or members still use the group) |
| Clock advanced, full reconcile | everyone |

Scoping is an optimisation, not a correctness requirement (see [§8](#8-why-it-stays-correct)).

## 5. Previews and coverage checks

<p align="center">
  <img src="docs/diagrams/preview.svg" alt="Preview: run the real command in a rolled-back transaction" width="460">
  <br>
  <sub><i>Figure 5. A preview runs the real command, then rolls it back.</i></sub>
</p>

Every write route accepts `?dryRun=true`. The preview runs **the real command** in a transaction that is always rolled back, so a preview can't disagree with the commit.

Previews also check **coverage**: would anyone be left without a required policy (pay schedule, holiday calendar, …)? Assignments only change on the dates an input takes effect (`changeDates`), so checking today plus each of those dates, up to the change's last boundary, covers every state in between. That is how a preview catches gaps that never show up on the effective date alone:

- moving "US holiday calendar" to start next June leaves US staff without one *until then*;
- a rule that ends early leaves people without cover *from that date*;
- a future-dated hire is checked from their first day, past every tenure threshold a rule uses.

A gap left on purpose by an exclude rule ("contractors set their own hours") is reported as an exclusion, not a gap.

## 6. Time-driven changes

<p align="center">
  <img src="docs/diagrams/time.svg" alt="Time-driven changes: nightly sweep and forecast">
  <br>
  <sub><i>Figure 6. Nothing is scheduled: dates in the inputs drive both the nightly sweep and the forecast.</i></sub>
</p>

Nothing is scheduled. Tenure thresholds, future-dated changes and rule windows are just dates in the inputs. The nightly job advances the clock and sweeps everyone; whatever now resolves differently is applied and logged against that clock change. The same dates feed the forecast, so the dashboard can list upcoming changes with their causes and diffs and fast-forward to any of them.

## 7. Auditability: "why does X have Y as of Z?"

<p align="center">
  <img src="docs/diagrams/explain.svg" alt="Sequence: the explain endpoint">
  <br>
  <sub><i>Figure 7. Answering “why does X have Y as of Z?”.</i></sub>
</p>

`GET /api/employees/:id/explain?date=Z` re-derives the answer from the effective-dated inputs. It returns:

- the **facts** the resolver saw on Z: attributes, derived facts and groups;
- the **explanation** in English: the deciding rule version, rejected alternatives with reasons, and tie warnings;
- the **history**: each assignment event joined to the change that caused it, with what changed, when and by whom.

Because rule versions are immutable and `change_log` stores before and after for every input change, any past answer can be traced back to the edit that produced it.

## 8. Why it stays correct

| Guarantee | How |
|---|---|
| Resolution has one definition | A single pure resolver is used by every read, write, preview and job. |
| Results are deterministic | A total order over candidates; tested in both load orders. |
| Writes are atomic | Command, change log, reconciliation and events share one transaction. |
| Materialised state can't drift | `reconcile()` is an idempotent recompute-and-diff. A full sweep (`POST /api/admin/reconcile`) repairs anything, and a fuzz test checks that 60 random scoped changes leave it nothing to fix. |
| Previews match commits | A preview *is* the command, rolled back. |
| History is immutable | Effective-dated inputs are split, never overwritten in the past; rule versions and logs are append-only. |

## 9. From prototype to production

- **Postgres** instead of SQLite: JSONB selectors and attributes, `company_id` with row-level security, and a partial unique index on `(employee_id, policy_type_id)` for single slots.
- **Outbox and worker:** commands commit inputs and an outbox row; a worker reconciles asynchronously and publishes assignment events to Payroll, IT and the LMS.
- **Scale:** reads dominate. A company-wide rule edit for 10k employees and hundreds of rules takes seconds in a worker, partitioned by company; indexing rules by the inputs they read cuts it further.

More in [README §4](README.md#4-architecture-choices-and-trade-offs) and [Appendix D](docs/appendix.md#d-trade-offs-and-limitations-in-full).

---

<sub><b>About the diagrams.</b> They live in [`docs/diagrams`](docs/diagrams). The Mermaid sources (`*.mmd`) re-render with `sh docs/diagrams/render.sh`; `system-overview.svg` and `resolution.svg` are hand-drawn SVG and are edited directly.</sub>
