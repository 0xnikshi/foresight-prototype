/** Promise-based confirm dialog: `if (!(await confirm({ title }))) return;`. Rendered by <ConfirmHost>. */
import type { PresentedDiff } from "@/api/types";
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
