/** Promise-based confirm dialog: `if (!(await confirm({ title }))) return;`. Rendered by <ConfirmHost>. */
import type { CoveragePreview, PresentedDiff } from "@/api/types";
import { peopleMissing } from "@/lib/coverage";
import { shallowRef } from "vue";

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** Muted line above the diff, e.g. "Impact today: 2 added, 0 removed". */
  note?: string;
  diff?: PresentedDiff;
  confirmLabel?: string;
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

export const pendingConfirm = shallowRef<Pending | null>(null);

export function confirm(options: ConfirmOptions): Promise<boolean> {
  pendingConfirm.value?.resolve(false);
  return new Promise((resolve) => (pendingConfirm.value = { ...options, resolve }));
}

export function settleConfirm(ok: boolean) {
  pendingConfirm.value?.resolve(ok);
  pendingConfirm.value = null;
}

/** The sentences for gaps a change itself would cause ("5 people will have no Holiday calendar …"); empty if none. */
export const newGapSentences = (p: Pick<CoveragePreview, "coverage" | "date">) => peopleMissing(p.coverage.gaps.filter((g) => g.isNew), p.date);

/**
 * Before saving a change whose (fresh) preview would leave people without a required policy, ask.
 * Resolves true straight away when there's nothing to ask about.
 */
export function confirmGaps(p: Pick<CoveragePreview, "coverage" | "date">, confirmLabel: string): Promise<boolean> {
  const missing = newGapSentences(p);
  if (!missing.length) return Promise.resolve(true);
  return confirm({
    title: "Leave people without a required policy?",
    message: `After this change, ${missing.join("; ")}.`,
    note: GAP_NOTE,
    confirmLabel,
  });
}

export const GAP_NOTE = "Everyone needs one. The dashboard's Coverage card flags it until a rule or default covers them.";
