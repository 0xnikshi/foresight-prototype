import { describe, expect, it } from "vitest";
import type { CoveragePreview, CoverageSpan } from "../api/types";
import { confirmGaps, newGapSentences, pendingConfirm, settleConfirm } from "./useConfirm";

const span = (employeeName: string, isNew: boolean, from = "2026-12-05", until: string | null = null): CoverageSpan => ({
  employeeId: employeeName,
  employeeName,
  policyTypeId: "holiday_calendar",
  policyTypeName: "Holiday calendar",
  reason: "No rule matches and Holiday calendar has no default",
  isNew,
  from,
  until,
});
const preview = (gaps: CoverageSpan[], date = "2026-12-05"): Pick<CoveragePreview, "coverage" | "date"> => ({ date, coverage: { gaps, excluded: [], resolved: [] } });

describe("asking before a change that leaves people without a required policy", () => {
  it("only gaps the change causes count", () => {
    expect(newGapSentences(preview([span("Priya Sharma", false), span("Ravi Kumar", true)]))).toEqual(["Ravi Kumar will have no Holiday calendar"]);
  });

  it("doesn't ask when the change causes no gap", async () => {
    expect(await confirmGaps(preview([span("Priya Sharma", false)]), "Remove anyway")).toBe(true);
    expect(pendingConfirm.value).toBeNull();
  });

  it("asks with the dated sentence when it does, and Cancel stops the save", async () => {
    const answer = confirmGaps(preview([span("Priya Sharma", true, "2027-02-01")]), "Remove anyway");
    expect(pendingConfirm.value).toMatchObject({
      title: "Leave people without a required policy?",
      message: "After this change, Priya Sharma will have no Holiday calendar from Feb 1, 2027.",
      confirmLabel: "Remove anyway",
    });
    settleConfirm(false);
    expect(await answer).toBe(false);
  });
});
