// Leave rules shared by the Leave page (client) and its server actions —
// deliberately no "server-only" import. See 0121_leave_requests.sql.

import type { LeaveDayPart, LeaveStatus, LeaveType } from "./supabase/database.types";

/** Annual-leave days a person gets in a calendar year unless the Master Admin sets their own figure. */
export const DEFAULT_ANNUAL_ALLOWANCE = 28;

export const LEAVE_TYPES: { value: LeaveType; label: string; hint: string }[] = [
  { value: "annual", label: "Annual leave", hint: "Holiday. Counts against the yearly allowance." },
  { value: "sick", label: "Sick leave", hint: "Illness or a medical appointment." },
  { value: "unpaid", label: "Unpaid leave", hint: "Time off without pay." },
  { value: "compassionate", label: "Compassionate leave", hint: "Bereavement or a family emergency." },
  { value: "other", label: "Other", hint: "Anything else. Say what it is in the reason." },
];

export const LEAVE_TYPE_LABEL: Record<LeaveType, string> = Object.fromEntries(LEAVE_TYPES.map((t) => [t.value, t.label])) as Record<
  LeaveType,
  string
>;

export const LEAVE_STATUS_LABEL: Record<LeaveStatus, string> = {
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

export const DAY_PART_LABEL: Record<LeaveDayPart, string> = {
  full: "Full day",
  am: "Half day (morning)",
  pm: "Half day (afternoon)",
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function isIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function utc(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function addDays(day: string, n: number): string {
  const d = utc(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Sunday is the company's day off (lib/businessHours.ts), so it never counts as a leave day. */
export function isWorkingDay(day: string): boolean {
  return utc(day).getUTCDay() !== 0;
}

/**
 * Leave days between two dates, both included: Monday to Saturday count 1,
 * Sunday 0. A single day taken as a half day counts 0.5.
 */
export function countLeaveDays(start: string, end: string, dayPart: LeaveDayPart = "full"): number {
  if (!isIsoDate(start) || !isIsoDate(end) || end < start) return 0;
  if (start === end) return isWorkingDay(start) ? (dayPart === "full" ? 1 : 0.5) : 0;
  let total = 0;
  for (let day = start; day <= end; day = addDays(day, 1)) {
    if (isWorkingDay(day)) total += 1;
  }
  return total;
}

/** "Mon 21 Dec 2026" */
export function shortDate(day: string): string {
  const d = utc(day);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "Mon 21 Dec 2026", "Mon 21 Dec 2026 (morning)" or "Mon 21 – Wed 23 Dec 2026". */
export function formatLeaveRange(start: string, end: string, dayPart: LeaveDayPart = "full"): string {
  if (start === end) {
    return dayPart === "full" ? shortDate(start) : `${shortDate(start)} (${dayPart === "am" ? "morning" : "afternoon"})`;
  }
  const a = utc(start);
  const b = utc(end);
  const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
  const sameMonth = sameYear && a.getUTCMonth() === b.getUTCMonth();
  const left = sameMonth
    ? `${WEEKDAYS[a.getUTCDay()]} ${a.getUTCDate()}`
    : sameYear
      ? `${WEEKDAYS[a.getUTCDay()]} ${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]}`
      : shortDate(start);
  return `${left} – ${shortDate(end)}`;
}

/** "1 day", "0.5 days", "3 days" */
export function formatDays(days: number): string {
  const n = Math.round(days * 10) / 10;
  return `${n} ${n === 1 ? "day" : "days"}`;
}

/**
 * Leave days of a request that fall between two dates (both included) — so
 * a request from 29 Dec to 3 Jan is split across both years' allowances.
 */
export function daysWithin(request: { startDate: string; endDate: string; dayPart: LeaveDayPart; days: number }, from: string, to: string): number {
  if (to < from || request.endDate < from || request.startDate > to) return 0;
  if (request.startDate >= from && request.endDate <= to) return Number(request.days);
  return countLeaveDays(request.startDate < from ? from : request.startDate, request.endDate > to ? to : request.endDate);
}

/** Whether two date ranges share at least one day. */
export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

/** One leave request as the Leave page shows it. */
export interface LeaveEntry {
  id: string;
  userId: string;
  userName: string;
  leaveType: LeaveType;
  startDate: string;
  endDate: string;
  dayPart: LeaveDayPart;
  days: number;
  reason: string | null;
  status: LeaveStatus;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  /** Added by the Master Admin for this person, rather than asked for by them. */
  addedByAdmin: boolean;
}

export interface LeaveBalance {
  allowance: number;
  /** Approved annual leave on or before today. */
  taken: number;
  /** Approved annual leave after today. */
  booked: number;
  /** Annual leave waiting for approval. */
  pending: number;
  /** Allowance minus taken and booked (pending not taken off yet). */
  remaining: number;
  sick: number;
  /** Unpaid, compassionate and other approved leave. */
  otherLeave: number;
}

/** One person's leave for a calendar year, from their requests (any year — only the days inside `year` count). */
export function leaveBalance(entries: LeaveEntry[], year: number, allowance: number, today: string): LeaveBalance {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const b: LeaveBalance = { allowance, taken: 0, booked: 0, pending: 0, remaining: 0, sick: 0, otherLeave: 0 };
  for (const e of entries) {
    if (e.status === "pending" && e.leaveType === "annual") b.pending += daysWithin(e, from, to);
    if (e.status !== "approved") continue;
    if (e.leaveType === "annual") {
      b.taken += daysWithin(e, from, today < to ? today : to);
      b.booked += daysWithin(e, today >= from ? addDays(today, 1) : from, to);
    } else if (e.leaveType === "sick") {
      b.sick += daysWithin(e, from, to);
    } else {
      b.otherLeave += daysWithin(e, from, to);
    }
  }
  b.remaining = allowance - b.taken - b.booked;
  return b;
}
