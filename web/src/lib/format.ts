/** Display formatting shared by every view. Dates are business dates (YYYY-MM-DD) and are shown in UTC so they never shift. */

export const fmtDate = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { hour: "numeric", minute: "2-digit", month: "short", day: "numeric", year: "numeric" });

export const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** "Sales leads" → "sales-leads": the id format group ids must follow. */
export const slug = (t: string) =>
  t
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** "E-006" style ids: the next free number after the highest existing one. */
export const nextEmployeeId = (ids: string[]) => {
  const max = Math.max(0, ...ids.map((id) => parseInt(id.replace(/\D/g, ""), 10) || 0));
  return `E-${String(max + 1).padStart(3, "0")}`;
};

export const initials = (name: string) =>
  name
    .split(" ")
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2);

/** The calendar day before an ISO date ("2027-01-15" → "2027-01-14"). */
export const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
