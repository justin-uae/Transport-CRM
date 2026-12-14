// Day / week / month / custom date range windows for the Sales report. Pure date maths on
// "YYYY-MM-DD" strings (UK calendar days), shared by the page and the report.
import { MONTH_NAMES, formatDate } from "./formatDate";

export type SalesPeriod = "day" | "week" | "month" | "custom";

export interface SalesWindow {
  period: SalesPeriod;
  /** First day included. */
  from: string;
  /** Last day included. */
  to: string;
  /** Day after `to`. */
  endExclusive: string;
  label: string;
  /** Anchor dates for the previous / next window. */
  prev: string;
  next: string;
  /** Every day in the window, oldest first. */
  days: string[];
}

export function addDays(dayIso: string, days: number): string {
  const d = new Date(`${dayIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "14 Dec 2026" */
export function shortDay(dayIso: string): string {
  const [y, m, d] = dayIso.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTH_NAMES[m! - 1]!.slice(0, 3)} ${y}`;
}

export function isPeriod(value: string | undefined): value is SalesPeriod {
  return value === "day" || value === "week" || value === "month" || value === "custom";
}

/** True only for a real calendar day — "2026-02-31" is rejected rather than rolled over. */
export function isDay(value: string | undefined): value is string {
  // 20xx only, so a hand-typed year can't ask for thousands of years of days.
  if (!value || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function daysBetween(from: string, endExclusive: string): string[] {
  const days: string[] = [];
  for (let d = from; d < endExclusive; d = addDays(d, 1)) days.push(d);
  return days;
}

/** Any two dates, both included, in either order. Previous/next move by the same number of days. */
export function customWindow(a: string, b: string): SalesWindow {
  const [from, to] = a <= b ? [a, b] : [b, a];
  const endExclusive = addDays(to, 1);
  const days = daysBetween(from, endExclusive);
  return {
    period: "custom",
    from,
    to,
    endExclusive,
    label: from === to ? formatDate(from) : `${shortDay(from)} – ${shortDay(to)}`,
    prev: addDays(from, -days.length),
    next: endExclusive,
    days,
  };
}

/** The day, Monday-to-Sunday week, or calendar month that `anchor` falls in. */
export function salesWindow(period: Exclude<SalesPeriod, "custom">, anchor: string): SalesWindow {
  let from = anchor;
  let endExclusive = addDays(anchor, 1);
  let label = formatDate(anchor);

  if (period === "week") {
    const weekday = new Date(`${anchor}T00:00:00Z`).getUTCDay();
    from = addDays(anchor, -((weekday + 6) % 7));
    endExclusive = addDays(from, 7);
    label = `${shortDay(from)} – ${shortDay(addDays(from, 6))}`;
  } else if (period === "month") {
    from = `${anchor.slice(0, 7)}-01`;
    endExclusive = `${addDays(from, 31).slice(0, 7)}-01`;
    label = `${MONTH_NAMES[Number(from.slice(5, 7)) - 1]} ${from.slice(0, 4)}`;
  }

  return {
    period,
    from,
    to: addDays(endExclusive, -1),
    endExclusive,
    label,
    prev: addDays(from, -1),
    next: endExclusive,
    days: daysBetween(from, endExclusive),
  };
}
