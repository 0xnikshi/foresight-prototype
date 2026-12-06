import { describe, expect, it } from "vitest";
import type { CoverageEntry } from "../api/types";
import { changeSentence, excludedNote, firstName, missingSentence, peopleMissing, peopleResolved } from "./coverage";

const gap = (policyTypeName: string, reason = `No rule matches and ${policyTypeName} has no default`, employeeName = "Priya Sharma"): CoverageEntry => ({
  employeeId: "E-007",
  employeeName,
  policyTypeId: policyTypeName.toLowerCase().replace(/ /g, "_"),
  policyTypeName,
  reason,
});

describe("onboarding coverage wording", () => {
  it("names the new hire by first name and lists what they'd be missing", () => {
    expect(missingSentence("Priya Sharma", [gap("Holiday calendar")])).toBe("Priya will have no Holiday calendar");
    expect(missingSentence("Priya Sharma", [gap("Holiday calendar"), gap("Pay schedule")])).toBe("Priya will have no Holiday calendar or Pay schedule");
    expect(missingSentence("Priya", [gap("Holiday calendar"), gap("Pay schedule"), gap("Work schedule")])).toBe(
      "Priya will have no Holiday calendar, Pay schedule or Work schedule",
    );
  });

  it("says nothing when nothing is missing, and copes with a blank name", () => {
    expect(missingSentence("Priya Sharma", [])).toBeNull();
    expect(firstName("  ")).toBe("This person");
    expect(firstName("  Ana  María López ")).toBe("Ana");
  });

  it("says what an attribute change would leave someone without", () => {
    expect(changeSentence("Emma Schmidt", [gap("Holiday calendar")])).toBe("After this change, Emma will have no Holiday calendar");
    expect(changeSentence("Emma Schmidt", [])).toBeNull();
  });

  it("describes deliberate exclusions with the rule that made them", () => {
    expect(excludedNote([gap("Work schedule", 'Excluded by rule "Contractors set their own hours"')])).toBe(
      'Work schedule (Excluded by rule "Contractors set their own hours")',
    );
  });

  const D = "2026-12-05";
  const span = (e: CoverageEntry, from = D, until: string | null = null) => ({ ...e, isNew: true, from, until });

  it("rule previews say who would be left without what, grouped by slot", () => {
    const hol = (name: string) => span(gap("Holiday calendar", undefined, name));
    expect(peopleMissing([hol("Carla Diaz")], D)).toEqual(["Carla Diaz will have no Holiday calendar"]);
    expect(peopleMissing([hol("Ava Chen"), hol("Ben Okafor")], D)).toEqual(["Ava Chen and Ben Okafor will have no Holiday calendar"]);
    expect(peopleMissing(["Ava Chen", "Ben Okafor", "Carla Diaz", "Dev Patel", "Hector Ruiz"].map(hol), D)).toEqual([
      "5 people will have no Holiday calendar (Ava Chen, Ben Okafor, Carla Diaz, Dev Patel and Hector Ruiz)",
    ]);
    expect(peopleMissing([hol("Ava Chen"), span(gap("Pay schedule", undefined, "Ava Chen")), hol("Ben Okafor")], D)).toEqual([
      "Ava Chen and Ben Okafor will have no Holiday calendar",
      "Ava Chen will have no Pay schedule",
    ]);
  });

  it("says when, if the gap doesn't simply start on the preview date: a later rule start, or an earlier end", () => {
    const hol = (name: string, from: string, until: string | null) => span(gap("Holiday calendar", undefined, name), from, until);
    // R-010 moved to start next June: the preview is for Jun 1, but people are uncovered from today until then.
    expect(peopleMissing([hol("Ava Chen", D, "2027-06-01"), hol("Ben Okafor", D, "2027-06-01")], "2027-06-01")).toEqual([
      "Ava Chen and Ben Okafor will have no Holiday calendar from Dec 5, 2026 until Jun 1, 2027",
    ]);
    // R-010 ending in March: from then on.
    expect(peopleMissing([hol("Ava Chen", "2027-03-01", null)], D)).toEqual(["Ava Chen will have no Holiday calendar from Mar 1, 2027"]);
    // Different spans are separate sentences.
    expect(peopleMissing([hol("Ava Chen", D, null), hol("Ben Okafor", "2027-03-01", null)], D)).toEqual([
      "Ava Chen will have no Holiday calendar",
      "Ben Okafor will have no Holiday calendar from Mar 1, 2027",
    ]);
  });

  it("and whose gap a rule change fixes, and from when", () => {
    expect(peopleResolved([{ ...gap("Holiday calendar"), from: D }], D)).toEqual(["Priya Sharma will now have a Holiday calendar"]);
    expect(peopleResolved([{ ...gap("Holiday calendar"), from: "2027-01-01" }], D)).toEqual(["Priya Sharma will now have a Holiday calendar from Jan 1, 2027"]);
    expect(peopleResolved([], D)).toEqual([]);
  });

  it("onboarding: says when a hire's gap starts or ends, if not simply from their first day", () => {
    const at = (type: string, from: string, until: string | null = null) => ({ ...gap(type), from, until });
    const first = "2027-01-15";
    expect(missingSentence("Priya Sharma", [at("Holiday calendar", first)], first)).toBe("Priya will have no Holiday calendar");
    expect(missingSentence("Priya Sharma", [at("Holiday calendar", "2027-03-01")], first)).toBe("Priya will have no Holiday calendar from Mar 1, 2027");
    expect(missingSentence("Priya Sharma", [at("Holiday calendar", first, "2028-01-15")], first)).toBe(
      "Priya will have no Holiday calendar from Jan 15, 2027 until Jan 15, 2028",
    );
    expect(missingSentence("Priya Sharma", [at("Holiday calendar", first), at("Pay schedule", first), at("Work schedule", "2027-03-01")], first)).toBe(
      "Priya will have no Holiday calendar or Pay schedule, and no Work schedule from Mar 1, 2027",
    );
  });
});
