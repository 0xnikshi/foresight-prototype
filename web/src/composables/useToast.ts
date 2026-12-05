/** App-wide toast: one message at a time, bottom-right, auto-dismissed. Rendered by <ToastHost>. */
import { setApiErrorHandler } from "@/api/client";
import type { PresentedDiff } from "@/api/types";
import { shallowRef } from "vue";

export interface ToastMessage {
  id: number;
  title: string;
  message?: string;
  /** Assignment changes to list under the message. */
  diff?: PresentedDiff;
}

export const currentToast = shallowRef<ToastMessage | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;

export function toast(title: string, message?: string, diff?: PresentedDiff) {
  currentToast.value = { id: ++seq, title, message, diff };
  clearTimeout(timer);
  timer = setTimeout(dismissToast, 7000);
}

export function dismissToast() {
  currentToast.value = null;
}

// Every failed API call surfaces here unless the caller asked for quiet.
setApiErrorHandler((err) => toast("Something went wrong", [err.body.error, err.detail].filter(Boolean).join(": ")));
