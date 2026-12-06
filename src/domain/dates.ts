import type { ISODate } from "./types.js";

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isISODate(s: unknown): s is ISODate {
  if (typeof s !== "string" || !ISO_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function today(): ISODate {
  return new Date().toISOString().slice(0, 10);
}

/** Half-open containment: from <= date < to (to = null means open-ended). */
export function inRange(date: ISODate, from: ISODate, to: ISODate | null): boolean {
  return from <= date && (to === null || date < to);
}

/**
 * Whole-and-fractional years between two dates, using calendar anniversaries
 * so "2 years of tenure" flips exactly on the 2nd anniversary.
 */
export function yearsBetween(from: ISODate, to: ISODate): number {
  if (to < from) return 0;
  const [fy, fm, fd] = from.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = to.split("-").map(Number) as [number, number, number];
  let years = ty - fy;
  if (tm < fm || (tm === fm && td < fd)) years -= 1;
  const anniversary = addYears(from, years);
  const next = addYears(from, years + 1);
  const frac = daysBetween(anniversary, to) / daysBetween(anniversary, next);
  return Math.round((years + frac) * 1000) / 1000;
}

export function addYears(date: ISODate, years: number): ISODate {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  // Feb 29 anniversaries land on Mar 1 in non-leap years.
  const out = new Date(Date.UTC(y + years, m - 1, d));
  return out.toISOString().slice(0, 10);
}

export function addDays(date: ISODate, days: number): ISODate {
  const out = new Date(`${date}T00:00:00Z`);
  out.setUTCDate(out.getUTCDate() + days);
  return out.toISOString().slice(0, 10);
}

function daysBetween(a: ISODate, b: ISODate): number {
  return (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
}

/**
 * The days around when tenure counted from `hire` crosses `years` (the day before, of, and after), so a check on
 * each of them sees both sides of a "tenure ≥ / > / < / ≤ years" condition. For whole years that is the anniversary.
 */
export function tenureCrossing(hire: ISODate, years: number): ISODate[] {
  const whole = Math.floor(years);
  const anniversary = addYears(hire, whole);
  const day = addDays(anniversary, Math.ceil((years - whole) * daysBetween(anniversary, addYears(hire, whole + 1))));
  return [addDays(day, -1), day, addDays(day, 1)];
}
