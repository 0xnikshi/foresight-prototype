/**
 * Typed client for the Foresight API. Every endpoint the UI uses is one function here, so views never
 * build URLs or parse responses themselves. Requests go to /api on the same origin; in development
 * Vite proxies that to the Hono server on :5000 (see vite.config.ts).
 */
import { authHeader, endSession } from "@/stores/session";
import type {
  ApiErrorBody,
  AssignmentEvent,
  AttrValue,
  AuditChange,
  CommandResult,
  Coverage,
  CoveragePreview,
  EmployeeResolution,
  Explanation,
  Group,
  HirePreview,
  ISODate,
  Person,
  PolicyType,
  Rule,
  RuleInput,
  Stats,
  UpcomingEntry,
} from "./types";

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: ApiErrorBody,
  ) {
    super(body.error);
  }
  /** "error message: field problem; field problem" for display. */
  get detail(): string {
    return this.body.issues?.map((i) => `${i.path.join(".")} ${i.message}`).join("; ") ?? "";
  }
}

type ErrorHandler = (err: ApiError) => void;
let onError: ErrorHandler = () => {};
/** The toast host registers itself here so every failed request is shown to the admin once. */
export const setApiErrorHandler = (fn: ErrorHandler) => (onError = fn);

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  /** Don't toast on failure: the caller handles the error itself. */
  quiet?: boolean;
}

async function request<T>(path: string, { method = "GET", body, quiet }: RequestOptions = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    // The Bearer token identifies the admin; the server records them as the actor of every change.
    headers: { "content-type": "application/json", ...authHeader() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as unknown;
  if (!res.ok) {
    const err = new ApiError(res.status, json as ApiErrorBody);
    // 401: the session expired or was revoked. End it here; the router sends the admin back to sign-in,
    // which explains why, so there's no toast.
    if (res.status === 401) endSession(err.body.code === "session_expired" ? "expired" : "rejected");
    else if (!quiet) onError(err);
    throw err;
  }
  return json as T;
}

const qs = (params: Record<string, string | number | boolean | undefined>) => {
  const p = Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][];
  return p.length ? `?${new URLSearchParams(p.map(([k, v]) => [k, String(v)]))}` : "";
};

// ------------------------------------------------------------ inputs

export interface HireInput {
  id: string;
  name: string;
  hireDate: ISODate;
  attributes: Record<string, AttrValue>;
}
export interface UpdateInput {
  effectiveDate: ISODate;
  changes: Record<string, AttrValue>;
}
export interface MemberInput {
  employeeId: string;
  effectiveDate: ISODate;
}

// ------------------------------------------------------------ endpoints

export const api = {
  system: () => request<{ clock: ISODate }>("/system"),
  stats: () => request<Stats>("/stats"),
  upcoming: (days: number) => request<UpcomingEntry[]>(`/upcoming${qs({ days })}`),
  coverage: (date: ISODate) => request<Coverage>(`/coverage${qs({ date })}`),
  policyTypes: () => request<PolicyType[]>("/policy-types"),
  /** Demo fast-forward: move "today" and run the nightly job for it. */
  setClock: (date: ISODate) => request<CommandResult>("/admin/clock", { method: "POST", body: { date } }),

  employees: {
    list: (date: ISODate, upcoming = true) => request<Person[]>(`/employees${qs({ date, upcoming })}`),
    assignments: (id: string, date: ISODate) => request<EmployeeResolution>(`/employees/${id}/assignments${qs({ date })}`, { quiet: true }),
    explain: (id: string, date: ISODate) => request<Explanation>(`/employees/${id}/explain${qs({ date })}`),
    previewHire: (body: HireInput) => request<HirePreview>("/employees?dryRun=true", { method: "POST", body }),
    hire: (body: HireInput) => request<CommandResult>("/employees", { method: "POST", body }),
    previewUpdate: (id: string, body: UpdateInput) => request<CoveragePreview>(`/employees/${id}?dryRun=true`, { method: "PATCH", body }),
    update: (id: string, body: UpdateInput) => request<CommandResult>(`/employees/${id}`, { method: "PATCH", body }),
    previewTerminate: (id: string, terminationDate: ISODate) =>
      request<CoveragePreview>(`/employees/${id}/terminate?dryRun=true`, { method: "POST", body: { terminationDate } }),
    terminate: (id: string, terminationDate: ISODate) => request<CommandResult>(`/employees/${id}/terminate`, { method: "POST", body: { terminationDate } }),
  },

  rules: {
    list: () => request<Rule[]>("/rules"),
    previewCreate: (body: RuleInput) => request<CoveragePreview>("/rules?dryRun=true", { method: "POST", body }),
    create: (body: RuleInput) => request<CommandResult & { ruleId: string }>("/rules", { method: "POST", body }),
    previewUpdate: (id: string, body: Partial<RuleInput>) => request<CoveragePreview>(`/rules/${id}?dryRun=true`, { method: "PATCH", body }),
    update: (id: string, body: Partial<RuleInput>) => request<CommandResult>(`/rules/${id}`, { method: "PATCH", body }),
    previewDelete: (id: string) => request<CoveragePreview>(`/rules/${id}?dryRun=true`, { method: "DELETE" }),
    delete: (id: string) => request<CommandResult>(`/rules/${id}`, { method: "DELETE" }),
  },

  groups: {
    list: (date: ISODate) => request<Group[]>(`/groups${qs({ date })}`),
    create: (body: { id: string; name: string }) => request<CommandResult>("/groups", { method: "POST", body }),
    rename: (id: string, name: string) => request<CommandResult>(`/groups/${id}`, { method: "PATCH", body: { name } }),
    delete: (id: string) => request<CommandResult>(`/groups/${id}`, { method: "DELETE" }),
    previewAddMember: (id: string, body: MemberInput) => request<CoveragePreview>(`/groups/${id}/members?dryRun=true`, { method: "POST", body }),
    addMember: (id: string, body: MemberInput) => request<CommandResult>(`/groups/${id}/members`, { method: "POST", body }),
    previewRemoveMember: (id: string, employeeId: string, date: ISODate) =>
      request<CoveragePreview>(`/groups/${id}/members/${employeeId}${qs({ date, dryRun: true })}`, { method: "DELETE" }),
    removeMember: (id: string, employeeId: string, date: ISODate) =>
      request<CommandResult>(`/groups/${id}/members/${employeeId}${qs({ date })}`, { method: "DELETE" }),
  },

  audit: {
    changes: () => request<AuditChange[]>("/audit/changes"),
    events: (filter: { changeId?: number; employeeId?: string } = {}) => request<AssignmentEvent[]>(`/audit/assignments${qs(filter)}`),
  },
};
