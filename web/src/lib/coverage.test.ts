import { describe, expect, it } from "vitest";
import type { CoverageEntry } from "../api/types";
import { changeSentence, excludedNote, firstName, missingSentence } from "./coverage";

const gap = (policyTypeName: string, reason = `No rule matches and ${policyTypeName} has no default`): CoverageEntry => ({
  employeeId: "E-007",
  employeeName: "Priya Sharma",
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
});
