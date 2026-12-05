import { describe, expect, it } from "vitest";
import type { AssignmentEvent, AuditChange, Person } from "../api/types";
import { auditLanguage, isScheduled, when, type AuditContext } from "./audit";
import { plainText } from "./rich";

const person = (id: string, name: string, hireDate: string): Person => ({
  id,
  name,
  hireDate,
  attributes: {},
  derived: { tenureYears: 0, isManager: false, directReports: 0 },
  groups: [],
});

const change = (c: Partial<AuditChange> & Pick<AuditChange, "id" | "entity_type" | "entity_id" | "action">): AuditChange => ({
  at: "2026-01-10T10:00:00.000Z",
  actor: "people-ops@foresight.com",
  effective_date: "2026-01-10",
  before: null,
  after: null,
  ...c,
});

let eventId = 0;
const ev = (change_id: number, employee_id: string, action: AssignmentEvent["action"], policy_id: string, policy_type_id: string): AssignmentEvent => ({
  id: ++eventId,
  at: "2026-01-10T10:00:00.000Z",
  as_of: "2026-01-10",
  employee_id,
  policy_type_id,
  policy_id,
  action,
  rule_id: null,
  rule_version: null,
  change_id,
  actor: "x",
  cause_type: "employee",
  cause_id: employee_id,
  cause_action: "updated",
});

function ctx(changes: AuditChange[], events: AssignmentEvent[] = [], extra: Partial<AuditContext> = {}): AuditContext {
  const byChange: AuditContext["byChange"] = {};
  for (const e of events) (byChange[e.change_id] ??= []).push(e);
  return {
    changes,
    byChange,
    rules: {},
    groups: { oncall: "On-call rotation" },
    policies: {
      "pto.standard": { name: "Standard PTO", type: "Vacation" },
      "pto.tenured": { name: "Tenured PTO", type: "Vacation" },
      "app.slack": { name: "Slack", type: "App access" },
      "ben.home_office": { name: "Home Office Stipend", type: "Benefits" },
    },
    people: [person("E-003", "Carla Diaz", "2024-12-20"), person("E-006", "Hector Ruiz", "2022-03-01"), person("E-005", "Emma Novak", "2021-06-01")],
    clock: "2026-12-05",
    me: "admin@foresight.com",
    ...extra,
  };
}

describe("audit sentences", () => {
  it("describes a hire with title, department and location", () => {
    const c = change({ id: 1, entity_type: "employee", entity_id: "E-009", action: "hired", after: { name: "Nikhil Shinde", attributes: { title: "Engineer", department: "Engineering", country: "US", state: "CA" } } });
    expect(plainText(auditLanguage(ctx([c])).sentence(c))).toBe("Nikhil Shinde hired as Engineer, Engineering · CA, United States");
  });

  it("uses labels for attribute values and the future tense for scheduled changes", () => {
    const past = change({ id: 1, entity_type: "employee", entity_id: "E-003", action: "updated", before: { employmentType: "contractor" }, after: { employmentType: "full_time" } });
    const ahead = change({ id: 2, entity_type: "employee", entity_id: "E-006", action: "updated", effective_date: "2027-01-15", at: "2026-11-20T10:00:00.000Z", before: { state: "CA" }, after: { state: "TX" } });
    const lang = auditLanguage(ctx([ahead, past]));
    expect(plainText(lang.sentence(past))).toBe("Carla Diaz converted from Contractor to Full-time");
    expect(isScheduled(ahead)).toBe(true);
    expect(plainText(lang.sentence(ahead))).toBe("Hector Ruiz will move from CA to TX");
  });

  it("names group memberships and remembers people who have left", () => {
    const hired = change({ id: 1, entity_type: "employee", entity_id: "E-042", action: "hired", after: { name: "Gone Person", attributes: {} } });
    const joined = change({ id: 2, entity_type: "group_membership", entity_id: "oncall/E-042", action: "added" });
    expect(plainText(auditLanguage(ctx([joined, hired])).sentence(joined))).toBe("Gone Person joined On-call rotation");
  });

  it("dates rule edits by when they were recorded, not the rule's start date", () => {
    const edit = change({ id: 1, entity_type: "rule", entity_id: "R-005", action: "updated", effective_date: "2019-03-01", at: "2023-03-01T10:00:00.000Z" });
    expect(when(edit)).toBe("2023-03-01");
  });
});

describe("audit effects", () => {
  it("shows a same-slot swap as A → B", () => {
    const c = change({ id: 1, entity_type: "employee", entity_id: "E-003", action: "updated" });
    const lang = auditLanguage(ctx([c], [ev(1, "E-003", "removed", "pto.standard", "timeoff.vacation"), ev(1, "E-003", "added", "pto.tenured", "timeoff.vacation")]));
    expect(plainText(lang.effect(c))).toBe("Standard PTO → Tenured PTO");
  });

  it("collapses the same loss for several people into one line", () => {
    const c = change({ id: 1, entity_type: "rule", entity_id: "R-036", action: "updated" });
    const lang = auditLanguage(
      ctx([c], [ev(1, "E-003", "removed", "ben.home_office", "benefits"), ev(1, "E-006", "removed", "ben.home_office", "benefits"), ev(1, "E-005", "removed", "ben.home_office", "benefits")]),
    );
    expect(plainText(lang.effect(c))).toBe("Carla Diaz, Hector Ruiz, Emma Novak lost Home Office Stipend");
  });

  it("says when nothing changed yet for a scheduled change", () => {
    const c = change({ id: 1, entity_type: "employee", entity_id: "E-006", action: "updated", effective_date: "2027-01-15" });
    expect(plainText(auditLanguage(ctx([c])).effect(c))).toBe("nothing changes until then");
  });
});

describe("audit search", () => {
  const mine = change({ id: 2, entity_type: "group", entity_id: "oncall", action: "renamed", actor: "admin@foresight.com", before: { name: "Oncall" }, after: { name: "On-call rotation" } });
  const theirs = change({ id: 1, entity_type: "employee", entity_id: "E-003", action: "updated", before: { employmentType: "contractor" }, after: { employmentType: "full_time" } });
  const lang = auditLanguage(ctx([mine, theirs]));

  it("filters by type and by who made the change", () => {
    expect(lang.search("", "mine").map((c) => c.id)).toEqual([2]);
    expect(lang.search("", "group").map((c) => c.id)).toEqual([2]);
    expect(lang.search("", "employee").map((c) => c.id)).toEqual([1]);
  });

  it("requires every search word to match, case-insensitively", () => {
    expect(lang.search("carla FULL-TIME", "").map((c) => c.id)).toEqual([1]);
    expect(lang.search("carla rotation", "")).toEqual([]);
  });
});

describe("account unlocks", () => {
  const unlock = change({
    id: 7,
    entity_type: "account",
    entity_id: "priya",
    action: "unlocked",
    actor: "admin@foresight.com",
    effective_date: null,
    before: { locked: true, lockedUntil: "2026-12-05T10:35:00.000Z", failedSignIns: 5 },
    after: { locked: false, lockedUntil: null, failedSignIns: 0 },
  });
  const lang = auditLanguage(ctx([unlock]));

  it("reads as a sentence, made by you, with no policy effect", () => {
    expect(plainText(lang.sentence(unlock))).toBe("Account priya unlocked after too many failed sign-ins");
    expect(plainText(lang.effect(unlock))).toBe("can sign in again");
    expect(lang.actorName(unlock.actor)).toBe("you");
  });

  it("has its own filter and is searchable by username", () => {
    expect(lang.search("", "account").map((c) => c.id)).toEqual([7]);
    expect(lang.search("", "employee")).toEqual([]);
    expect(lang.search("priya unlocked", "").map((c) => c.id)).toEqual([7]);
  });
});

