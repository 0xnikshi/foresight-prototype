/**
 * The signed-in admin's session. Sign-in posts to /api/auth/login, which returns an opaque Bearer token
 * valid for 60 minutes; the API client sends it on every request. The session ends when:
 *  - the admin signs out (the token is revoked on the server too),
 *  - its window runs out (a timer fires at expiresAt, and we re-check when the tab becomes visible,
 *    since timers are paused while a laptop sleeps), or
 *  - the API rejects the token (401), e.g. after a server restart.
 * Stored in sessionStorage, so it survives a reload but not closing the tab.
 */
import { computed, ref } from "vue";

export interface SessionUser {
  id: string;
  username: string;
  name: string;
  email: string;
  role: string;
}
interface StoredSession {
  token: string;
  expiresAt: string;
  user: SessionUser;
}
export type EndReason = "signed-out" | "expired" | "rejected";

const KEY = "foresight.session";

function load(): StoredSession | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "null") as StoredSession | null;
  } catch {
    return null;
  }
}

const stored = load();
const storedExpired = stored !== null && Date.parse(stored.expiresAt) <= Date.now();
if (storedExpired) sessionStorage.removeItem(KEY);
const session = ref<StoredSession | null>(storedExpired ? null : stored);
/** Why the last session ended, so the sign-in page can say "your session expired". */
export const endReason = ref<EndReason | null>(storedExpired ? "expired" : null);

export const signedIn = computed(() => session.value !== null);
export const currentUser = computed(() => session.value?.user ?? null);
export const expiresAt = computed(() => session.value?.expiresAt ?? null);
/** The Authorization header for API requests, if signed in. */
export const authHeader = (): Record<string, string> => (session.value ? { authorization: `Bearer ${session.value.token}` } : {});

let timer: ReturnType<typeof setTimeout> | undefined;
function schedule() {
  clearTimeout(timer);
  if (session.value) timer = setTimeout(() => endSession("expired"), Math.max(0, Date.parse(session.value.expiresAt) - Date.now()));
}
document.addEventListener("visibilitychange", () => {
  if (session.value && Date.parse(session.value.expiresAt) <= Date.now()) endSession("expired");
});
schedule();

/** Clear the session locally. Navigation back to sign-in is handled by the router, which watches `signedIn`. */
export function endSession(reason: EndReason) {
  if (!session.value) return;
  clearTimeout(timer);
  sessionStorage.removeItem(KEY);
  endReason.value = reason;
  session.value = null;
}

const API_DOWN = "Can't reach the API. Is the backend running? Start it with npm run dev:api (Node 20.19+).";

/** Sign in. Resolves to an error message to show, or null on success. */
export async function signIn(username: string, password: string): Promise<string | null> {
  let res: Response;
  try {
    res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
  } catch {
    return API_DOWN;
  }
  const body = (await res.json().catch(() => null)) as (Partial<StoredSession> & { error?: string; attemptsLeft?: number }) | null;
  // Not a JSON reply from our API: the backend isn't running. In dev the proxy then reaches whatever else holds
  // port 5000 (on macOS, AirPlay answers 403 with an empty body) or fails with a 5xx.
  if (!body) return API_DOWN;
  if (!res.ok || !body.token || !body.expiresAt || !body.user) {
    // 429: locked after too many failures; the server's message says for how long.
    if (res.status === 429) return body.error ?? "Too many failed sign-ins. Try again in a few minutes.";
    if (res.status === 401) {
      const left = body.attemptsLeft;
      return left !== undefined && left <= 2
        ? `Incorrect username or password. ${left} ${left === 1 ? "attempt" : "attempts"} left before this account is locked for a few minutes.`
        : "Incorrect username or password.";
    }
    return body.error ?? `Sign-in failed (HTTP ${res.status}).`;
  }
  session.value = { token: body.token, expiresAt: body.expiresAt, user: body.user };
  sessionStorage.setItem(KEY, JSON.stringify(session.value));
  endReason.value = null;
  schedule();
  return null;
}

/** Sign out: revoke the token on the server (best effort), then clear it here. */
export async function signOut() {
  const headers = authHeader();
  endSession("signed-out");
  await fetch("/api/auth/logout", { method: "POST", headers }).catch(() => {});
}
