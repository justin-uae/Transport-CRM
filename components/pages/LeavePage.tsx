"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { CalendarPlus, CalendarDays, Pencil } from "lucide-react";
import { PageHead } from "@/components/ui/PageHead";
import { PageGuide } from "@/components/ui/PageGuide";
import { Panel } from "@/components/ui/Panel";
import { SectionTitle } from "@/components/ui/SectionTitle";
import { Alert } from "@/components/ui/Alert";
import { DatePicker } from "@/components/ui/DatePicker";
import { ConfirmDetailModal } from "@/components/ui/ConfirmDetailModal";
import { useToast } from "@/components/ui/Toast";
import { formatDateTime } from "@/lib/formatDate";
import {
  addDays,
  countLeaveDays,
  DAY_PART_LABEL,
  daysWithin,
  formatDays,
  formatLeaveRange,
  LEAVE_STATUS_LABEL,
  LEAVE_TYPE_LABEL,
  LEAVE_TYPES,
  leaveBalance,
  rangesOverlap,
  type LeaveBalance,
  type LeaveEntry,
} from "@/lib/leave";
import type { LeaveDayPart, LeaveStatus, LeaveType } from "@/lib/supabase/database.types";
import {
  cancelLeaveRequestAction,
  decideLeaveRequestAction,
  setLeaveAllowanceAction,
  submitLeaveRequestAction,
} from "@/app/(staff)/leave/actions";

export interface LeaveStaff {
  id: string;
  name: string;
  jobTitle: string | null;
}

interface Viewer {
  id: string;
  name: string;
  isMasterAdmin: boolean;
}

const inputClass = "w-full rounded-xl border bg-white px-3 py-2.5 text-sm";
const dateButtonClass = "flex w-full items-center justify-between gap-2 rounded-xl border bg-white px-3 py-2.5 text-sm";

const STATUS_STYLE: Record<LeaveStatus, string> = {
  pending: "bg-amber-50 text-amber-700",
  approved: "bg-emerald-50 text-emerald-700",
  rejected: "bg-red-50 text-red-700",
  cancelled: "bg-slate-100 text-slate-500",
};

const TYPE_DOT: Record<LeaveType, string> = {
  annual: "bg-primary-500",
  sick: "bg-rose-500",
  unpaid: "bg-slate-500",
  compassionate: "bg-violet-500",
  other: "bg-sky-500",
};

export function LeavePage({
  viewer,
  entries,
  staff,
  allowances,
  defaultAllowance,
  year,
  thisYear,
  today,
  tablesMissing,
}: {
  viewer: Viewer;
  entries: LeaveEntry[];
  staff: LeaveStaff[];
  allowances: Record<string, number>;
  defaultAllowance: number;
  year: number;
  thisYear: number;
  today: string;
  tablesMissing: boolean;
}) {
  const router = useRouter();
  const [requestOpen, setRequestOpen] = useState(false);
  const allowanceOf = (userId: string) => allowances[userId] ?? defaultAllowance;
  // Balances always use the year being looked at, but "left" for a new
  // request needs the request's own year — see RequestLeaveModal.
  const balanceOf = (userId: string, y = year) =>
    leaveBalance(
      entries.filter((e) => e.userId === userId),
      y,
      y === year ? allowanceOf(userId) : defaultAllowance,
      today,
    );

  const myEntries = entries.filter((e) => e.userId === viewer.id);
  const myBalance = balanceOf(viewer.id);

  const years = [thisYear + 1, thisYear, thisYear - 1, thisYear - 2];

  return (
    <div>
      <PageHead
        eyebrow="People"
        title="Leave"
        text={
          viewer.isMasterAdmin
            ? "Approve or reject time off, see who's away and everyone's annual leave."
            : "Ask for time off and see your requests and annual leave."
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            <PageGuide
              title="Leave"
              subtitle="Time off is asked for here and approved by the Master Admin."
              sections={[
                {
                  heading: "Asking for leave",
                  bullets: true,
                  body: [
                    "Press Request leave, choose the type and the first and last day. For a single day you can take the morning or the afternoon off (half a day).",
                    "Days are counted Monday to Saturday. Sundays are not counted.",
                    "The Master Admin gets an email and you get one back when it's approved or rejected.",
                    "You can't ask twice for the same day. Cancel the old request first.",
                  ],
                },
                {
                  heading: "Annual leave",
                  bullets: true,
                  body: [
                    `Everyone gets ${defaultAllowance} days a calendar year (January to December) unless the Master Admin sets a different number.`,
                    "Taken is approved leave up to today. Booked is approved leave still to come. Left is the allowance minus both.",
                    "Leave waiting for approval isn't taken off until it's approved. Leave over the new year is split between both years.",
                    "Sick, unpaid, compassionate and other leave don't use the allowance.",
                  ],
                },
                {
                  heading: "Cancelling",
                  bullets: true,
                  body: [
                    "You can cancel a request while it's waiting, or after it's approved as long as it hasn't started.",
                    "Once leave has started, ask the Master Admin to change it.",
                  ],
                },
                ...(viewer.isMasterAdmin
                  ? [
                      {
                        heading: "For the Master Admin",
                        bullets: true,
                        body: [
                          "Waiting for approval shows each request with the person's annual leave left and anyone else off on those days.",
                          "A reason is needed to reject, and it's sent to the person.",
                          "Add leave records time off for anyone (for example a sick day phoned in). It's approved straight away and no email is sent.",
                          "Change someone's yearly allowance with the pencil in Annual leave by person.",
                          "Every request, decision and cancellation is kept in Settings → Audit Log.",
                        ],
                      },
                    ]
                  : []),
              ]}
            />
            <select
              aria-label="Year"
              value={year}
              onChange={(e) => router.push(Number(e.target.value) === thisYear ? "/leave" : `/leave?year=${e.target.value}`)}
              className="rounded-xl border bg-white px-3 py-2.5 text-sm font-bold"
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={tablesMissing}
              onClick={() => setRequestOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl bg-primary-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-primary-700 disabled:opacity-50"
            >
              <CalendarPlus size={16} />
              {viewer.isMasterAdmin ? "Add leave" : "Request leave"}
            </button>
          </div>
        }
      />

      {tablesMissing && (
        <div className="mb-5">
          <Alert
            type="warning"
            title="Leave needs a database update"
            text="Apply migration 0121_leave_requests.sql in Supabase, then reload this page."
          />
        </div>
      )}

      {viewer.isMasterAdmin ? (
        <AdminView
          viewer={viewer}
          entries={entries}
          staff={staff}
          year={year}
          today={today}
          allowanceOf={allowanceOf}
          isCustomAllowance={(id) => id in allowances}
          balanceOf={balanceOf}
        />
      ) : (
        <>
          <BalanceStrip balance={myBalance} year={year} />
          <Panel className="mt-5">
            <SectionTitle title="My requests" sub="Newest dates first" />
            <EntryList entries={myEntries} viewer={viewer} today={today} showName={false} empty="You haven't asked for any leave yet." />
          </Panel>
        </>
      )}

      {requestOpen && (
        <RequestLeaveModal
          viewer={viewer}
          staff={staff}
          entries={entries}
          today={today}
          balanceFor={(userId, y) => balanceOf(userId, y)}
          onClose={() => setRequestOpen(false)}
        />
      )}
    </div>
  );
}

/* ----------------------------------------------------------------------- */

function BalanceStrip({ balance, year }: { balance: LeaveBalance; year: number }) {
  const items = [
    { label: `Allowance ${year}`, value: formatDays(balance.allowance) },
    { label: "Taken", value: formatDays(balance.taken) },
    { label: "Booked", value: formatDays(balance.booked) },
    { label: "Waiting approval", value: formatDays(balance.pending) },
    { label: "Left", value: formatDays(balance.remaining), strong: true, warn: balance.remaining < 0 },
  ];
  return (
    <div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {items.map((item) => (
          <div key={item.label} className={clsx("rounded-2xl border bg-white p-4", item.strong && "border-primary-200 bg-primary-50/40")}>
            <div className="text-xs font-bold text-slate-500">{item.label}</div>
            <div className={clsx("mt-1 text-xl font-black", item.warn ? "text-red-600" : "text-slate-900")}>{item.value}</div>
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Annual leave only. Other leave this year: sick {formatDays(balance.sick)}, unpaid, compassionate or other {formatDays(balance.otherLeave)}.
      </p>
    </div>
  );
}

function StatusBadge({ status }: { status: LeaveStatus }) {
  return <span className={clsx("shrink-0 rounded-full px-2.5 py-1 text-xs font-bold", STATUS_STYLE[status])}>{LEAVE_STATUS_LABEL[status]}</span>;
}

function TypeLabel({ type }: { type: LeaveType }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600">
      <span className={clsx("h-2 w-2 rounded-full", TYPE_DOT[type])} />
      {LEAVE_TYPE_LABEL[type]}
    </span>
  );
}

/** Whether this viewer may cancel this request — same rule as cancelLeaveRequestAction. */
function canCancel(entry: LeaveEntry, viewer: Viewer, today: string): boolean {
  if (entry.status !== "pending" && entry.status !== "approved") return false;
  if (viewer.isMasterAdmin) return true;
  if (entry.userId !== viewer.id) return false;
  return entry.status === "pending" || entry.startDate > today;
}

function EntryList({
  entries,
  viewer,
  today,
  showName,
  empty,
}: {
  entries: LeaveEntry[];
  viewer: Viewer;
  today: string;
  showName: boolean;
  empty: string;
}) {
  const [cancelling, setCancelling] = useState<LeaveEntry | null>(null);
  if (entries.length === 0) return <p className="mt-4 text-sm text-slate-500">{empty}</p>;
  return (
    <>
      <div className="mt-4 divide-y">
        {entries.map((e) => (
          <div key={e.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              {showName && <div className="font-bold text-slate-900">{e.userName}</div>}
              <div className={clsx("font-bold", showName ? "text-sm text-slate-700" : "text-slate-900")}>
                {formatLeaveRange(e.startDate, e.endDate, e.dayPart)} <span className="font-normal text-slate-500">· {formatDays(e.days)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                <TypeLabel type={e.leaveType} />
                {e.addedByAdmin && <span className="text-xs text-slate-500">Added by the Master Admin</span>}
              </div>
              {e.reason && <p className="mt-1 break-words text-sm text-slate-600">&ldquo;{e.reason}&rdquo;</p>}
              {e.reviewNote && (
                <p className="mt-1 break-words text-sm text-slate-600">
                  <b>{e.status === "rejected" ? "Reason for rejecting:" : "Note:"}</b> {e.reviewNote}
                </p>
              )}
              <p className="mt-1 text-xs text-slate-400">
                Asked {formatDateTime(e.createdAt)}
                {e.reviewedAt && (e.status === "approved" || e.status === "rejected")
                  ? ` · ${e.status === "approved" ? "Approved" : "Rejected"} by ${e.reviewedByName ?? "the Master Admin"}, ${formatDateTime(e.reviewedAt)}`
                  : ""}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <StatusBadge status={e.status} />
              {canCancel(e, viewer, today) && (
                <button type="button" onClick={() => setCancelling(e)} className="text-sm font-bold text-red-600 hover:underline">
                  Cancel
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {cancelling && <CancelModal entry={cancelling} viewer={viewer} onClose={() => setCancelling(null)} />}
    </>
  );
}

function CancelModal({ entry, viewer, onClose }: { entry: LeaveEntry; viewer: Viewer; onClose: () => void }) {
  const router = useRouter();
  const notify = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const own = entry.userId === viewer.id;
  return (
    <ConfirmDetailModal
      open
      onClose={() => !pending && onClose()}
      title="Cancel this leave?"
      description={
        entry.status === "approved"
          ? `This leave is already approved. Cancelling frees ${own ? "your" : `${entry.userName}'s`} days again.`
          : "The request is withdrawn and the Master Admin won't need to decide it."
      }
      details={[
        ...(own ? [] : [{ label: "Staff member", value: entry.userName }]),
        { label: "Type", value: LEAVE_TYPE_LABEL[entry.leaveType] },
        { label: "Dates", value: `${formatLeaveRange(entry.startDate, entry.endDate, entry.dayPart)} (${formatDays(entry.days)})`, fullWidth: true },
      ]}
      destructive
      confirmLabel="Cancel leave"
      cancelLabel="Keep it"
      pending={pending}
      error={error}
      onConfirm={() => {
        setError(null);
        startTransition(async () => {
          const result = await cancelLeaveRequestAction(entry.id);
          if (result.error) return setError(result.error);
          notify("Leave cancelled");
          onClose();
          router.refresh();
        });
      }}
    />
  );
}

/* ----------------------------------------------------------------------- */

function RequestLeaveModal({
  viewer,
  staff,
  entries,
  today,
  balanceFor,
  onClose,
}: {
  viewer: Viewer;
  staff: LeaveStaff[];
  entries: LeaveEntry[];
  today: string;
  balanceFor: (userId: string, year: number) => LeaveBalance;
  onClose: () => void;
}) {
  const router = useRouter();
  const notify = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const firstWorkingDay = addDays(today, 1);
  const [form, setForm] = useState({
    userId: viewer.id,
    leaveType: "annual" as LeaveType,
    startDate: firstWorkingDay,
    endDate: firstWorkingDay,
    dayPart: "full" as LeaveDayPart,
    reason: "",
  });

  const singleDay = form.startDate !== "" && form.startDate === form.endDate;
  const dayPart = singleDay ? form.dayPart : "full";
  const days = countLeaveDays(form.startDate, form.endDate, dayPart);
  const forOther = form.userId !== viewer.id;
  const person = staff.find((s) => s.id === form.userId);
  const year = Number((form.startDate || today).slice(0, 4));
  const balance = form.leaveType === "annual" ? balanceFor(form.userId, year) : null;
  const spansYears = form.startDate.slice(0, 4) !== form.endDate.slice(0, 4);
  const yearDays = spansYears ? countLeaveDays(form.startDate, `${year}-12-31`) : days;

  // Other people off on any of these days — only the Master Admin sees everyone's leave.
  const othersOff = viewer.isMasterAdmin
    ? entries.filter(
        (e) => e.userId !== form.userId && e.status === "approved" && form.startDate && form.endDate && rangesOverlap(e.startDate, e.endDate, form.startDate, form.endDate),
      )
    : [];

  function setStart(day: string) {
    setForm((f) => ({ ...f, startDate: day, endDate: f.endDate && f.endDate >= day ? f.endDate : day }));
  }

  function submit() {
    if (!form.startDate || !form.endDate) return setError("Choose the first and last day.");
    if (form.endDate < form.startDate) return setError("The last day can't be before the first day.");
    if (days <= 0) return setError("Those dates are all Sundays, which aren't working days.");
    if (form.leaveType === "other" && !form.reason.trim()) return setError("Say what the leave is for.");
    setError(null);
    startTransition(async () => {
      const result = await submitLeaveRequestAction({ ...form, dayPart });
      if (result.error) return setError(result.error);
      notify(viewer.isMasterAdmin ? (forOther ? `Leave added for ${person?.name ?? "them"}` : "Leave added") : "Leave request sent to the Master Admin");
      onClose();
      router.refresh();
    });
  }

  return (
    <ConfirmDetailModal
      open
      onClose={() => !pending && onClose()}
      title={viewer.isMasterAdmin ? "Add leave" : "Request leave"}
      description={
        viewer.isMasterAdmin
          ? "Leave you add is approved straight away. No email is sent."
          : "The Master Admin will approve or reject it, and you'll get an email either way."
      }
      confirmLabel={viewer.isMasterAdmin ? "Add leave" : "Send request"}
      pending={pending}
      error={error}
      onConfirm={submit}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {viewer.isMasterAdmin && (
          <div className="sm:col-span-2">
            <Field label="Staff member" required>
              <select value={form.userId} onChange={(e) => setForm((f) => ({ ...f, userId: e.target.value }))} className={inputClass}>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id === viewer.id ? `${s.name} (me)` : s.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        <div className="sm:col-span-2">
          <Field label="Type of leave" required>
            <select value={form.leaveType} onChange={(e) => setForm((f) => ({ ...f, leaveType: e.target.value as LeaveType }))} className={inputClass}>
              {LEAVE_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </Field>
          <p className="mt-1 text-xs text-slate-500">{LEAVE_TYPES.find((t) => t.value === form.leaveType)?.hint}</p>
        </div>
        <Field label="First day" required>
          <DatePicker value={form.startDate} onChange={setStart} className={dateButtonClass} />
        </Field>
        <Field label="Last day" required>
          <DatePicker
            value={form.endDate}
            onChange={(day) => setForm((f) => ({ ...f, endDate: day < f.startDate ? f.startDate : day }))}
            className={dateButtonClass}
          />
        </Field>
        {singleDay && (
          <div className="sm:col-span-2">
            <span className="mb-1 block text-xs font-bold text-slate-500">How much of the day</span>
            <div className="grid grid-cols-3 gap-2">
              {(["full", "am", "pm"] as LeaveDayPart[]).map((part) => (
                <button
                  key={part}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, dayPart: part }))}
                  className={clsx(
                    "rounded-xl border px-2 py-2 text-xs font-bold sm:text-sm",
                    form.dayPart === part ? "border-primary-500 bg-primary-50 text-primary-700" : "bg-white text-slate-600",
                  )}
                >
                  {part === "full" ? "Full day" : part === "am" ? "Morning" : "Afternoon"}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="sm:col-span-2">
          <Field label={form.leaveType === "other" ? "Reason" : "Reason or note"} required={form.leaveType === "other"}>
            <textarea
              value={form.reason}
              onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
              maxLength={1000}
              rows={2}
              placeholder={form.leaveType === "sick" ? "Optional" : "e.g. Family holiday"}
              className={inputClass}
            />
          </Field>
        </div>
      </div>

      <div className="mt-3 space-y-2 rounded-xl bg-slate-50 p-3 text-sm">
        <div>
          <b>{formatDays(days)}</b>
          <span className="text-slate-500"> {days > 0 && !singleDay ? "(Sundays not counted)" : singleDay && dayPart !== "full" ? `· ${DAY_PART_LABEL[dayPart]}` : ""}</span>
        </div>
        {balance && days > 0 && (
          <div className={clsx(balance.remaining - yearDays < 0 ? "font-bold text-red-600" : "text-slate-600")}>
            {forOther ? `${person?.name ?? "They"} has` : "You have"} {formatDays(balance.remaining)} of annual leave left in {year}
            {balance.pending > 0 ? ` (${formatDays(balance.pending)} more waiting approval)` : ""}.{" "}
            {balance.remaining - yearDays < 0 ? `This is ${formatDays(yearDays - balance.remaining)} over.` : `After this: ${formatDays(balance.remaining - yearDays)}.`}
            {spansYears ? ` This runs into the next year, so ${formatDays(yearDays)} count in ${year} and the rest in ${year + 1}.` : ""}
          </div>
        )}
        {othersOff.length > 0 && (
          <div className="text-amber-700">
            Also off then: {othersOff.map((e) => `${e.userName} (${formatLeaveRange(e.startDate, e.endDate, e.dayPart)})`).join(", ")}
          </div>
        )}
      </div>
    </ConfirmDetailModal>
  );
}

function Field({ label, required = false, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <label className="block min-w-0 text-sm">
      <span className="mb-1 block text-xs font-bold text-slate-500">
        {label}
        {required && <span className="text-red-500"> *</span>}
      </span>
      {children}
    </label>
  );
}

/* ----------------------------------------------------------------------- */

function AdminView({
  viewer,
  entries,
  staff,
  year,
  today,
  allowanceOf,
  isCustomAllowance,
  balanceOf,
}: {
  viewer: Viewer;
  entries: LeaveEntry[];
  staff: LeaveStaff[];
  year: number;
  today: string;
  allowanceOf: (userId: string) => number;
  isCustomAllowance: (userId: string) => boolean;
  balanceOf: (userId: string) => LeaveBalance;
}) {
  const [deciding, setDeciding] = useState<{ entry: LeaveEntry; approve: boolean } | null>(null);
  const [editingAllowance, setEditingAllowance] = useState<LeaveStaff | null>(null);
  const [filters, setFilters] = useState({ person: "", status: "", type: "" });

  const pendingList = useMemo(
    () => entries.filter((e) => e.status === "pending").sort((a, b) => (a.startDate < b.startDate ? -1 : 1)),
    [entries],
  );
  const approved = entries.filter((e) => e.status === "approved");
  const offToday = approved.filter((e) => e.startDate <= today && e.endDate >= today);
  const weekEnd = addDays(today, 7);
  const monthEnd = addDays(today, 30);
  const upcoming = approved
    .filter((e) => e.startDate > today && e.startDate <= monthEnd)
    .sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  const offThisWeek = new Set(approved.filter((e) => rangesOverlap(e.startDate, e.endDate, today, weekEnd)).map((e) => e.userId)).size;

  const history = entries
    .filter((e) => rangesOverlap(e.startDate, e.endDate, `${year}-01-01`, `${year}-12-31`))
    .filter((e) => (!filters.person || e.userId === filters.person) && (!filters.status || e.status === filters.status) && (!filters.type || e.leaveType === filters.type))
    .sort((a, b) => (a.startDate < b.startDate ? 1 : a.startDate > b.startDate ? -1 : a.userName.localeCompare(b.userName)));

  const stats = [
    { label: "Waiting for approval", value: String(pendingList.length), warn: pendingList.length > 0 },
    { label: "Off today", value: String(new Set(offToday.map((e) => e.userId)).size) },
    { label: "Off in the next 7 days", value: String(offThisWeek) },
    { label: `Annual leave approved in ${year}`, value: formatDays(staff.reduce((sum, s) => sum + balanceOf(s.id).taken + balanceOf(s.id).booked, 0)) },
  ];

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className={clsx("rounded-2xl border bg-white p-4", s.warn && "border-amber-200 bg-amber-50/50")}>
            <div className="text-xs font-bold text-slate-500">{s.label}</div>
            <div className={clsx("mt-1 text-2xl font-black", s.warn ? "text-amber-700" : "text-slate-900")}>{s.value}</div>
          </div>
        ))}
      </div>

      <Panel className="mt-5">
        <SectionTitle title="Waiting for approval" sub={pendingList.length ? "Soonest first" : undefined} />
        <div className="mt-4 space-y-3">
          {pendingList.map((e) => {
            const balance = balanceOf(e.userId);
            const clashes = approved.filter((o) => o.userId !== e.userId && rangesOverlap(o.startDate, o.endDate, e.startDate, e.endDate));
            const past = e.startDate <= today;
            const inYear = daysWithin(e, `${year}-01-01`, `${year}-12-31`);
            return (
              <div key={e.id} className="rounded-2xl border p-4">
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900">{e.userName}</div>
                    <div className="mt-0.5 text-sm font-bold text-slate-700">
                      {formatLeaveRange(e.startDate, e.endDate, e.dayPart)} <span className="font-normal text-slate-500">· {formatDays(e.days)}</span>
                    </div>
                    <div className="mt-1">
                      <TypeLabel type={e.leaveType} />
                    </div>
                    {e.reason && <p className="mt-1 break-words text-sm text-slate-600">&ldquo;{e.reason}&rdquo;</p>}
                    <div className="mt-2 space-y-1 text-xs">
                      {e.leaveType === "annual" && inYear > 0 && (
                        <p className={clsx(balance.remaining - inYear < 0 ? "font-bold text-red-600" : "text-slate-500")}>
                          {formatDays(balance.remaining)} of annual leave left in {year}.{" "}
                          {inYear !== e.days ? `${formatDays(inYear)} of this falls in ${year}. ` : ""}
                          {balance.remaining - inYear < 0
                            ? `Approving puts them ${formatDays(inYear - balance.remaining)} over.`
                            : `After this: ${formatDays(balance.remaining - inYear)}.`}
                        </p>
                      )}
                      {clashes.length > 0 && (
                        <p className="text-amber-700">
                          Also off: {clashes.map((o) => `${o.userName} (${formatLeaveRange(o.startDate, o.endDate, o.dayPart)})`).join(", ")}
                        </p>
                      )}
                      {past && <p className="text-amber-700">These dates have started or passed.</p>}
                      <p className="text-slate-400">Asked {formatDateTime(e.createdAt)}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      onClick={() => setDeciding({ entry: e, approve: true })}
                      className="rounded-xl bg-emerald-600 px-3.5 py-2 text-sm font-bold text-white hover:bg-emerald-700"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeciding({ entry: e, approve: false })}
                      className="rounded-xl border border-red-200 px-3.5 py-2 text-sm font-bold text-red-600 hover:bg-red-50"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          {pendingList.length === 0 && <p className="text-sm text-slate-500">Nothing waiting. New requests show up here and you get an email.</p>}
        </div>
      </Panel>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Panel>
          <SectionTitle title="Off today" />
          <OffList entries={offToday} empty="Everyone's in today." />
        </Panel>
        <Panel>
          <SectionTitle title="Coming up" sub="Approved leave starting in the next 30 days" />
          <OffList entries={upcoming} empty="No leave in the next 30 days." />
        </Panel>
      </div>

      <Panel className="mt-5">
        <SectionTitle title={`Annual leave by person, ${year}`} sub="Days, Monday to Saturday. Use the pencil to change someone's allowance." />
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b text-left text-xs font-bold uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-3">Staff member</th>
                <th className="px-2 py-2 text-right">Allowance</th>
                <th className="px-2 py-2 text-right">Taken</th>
                <th className="px-2 py-2 text-right">Booked</th>
                <th className="px-2 py-2 text-right">Waiting</th>
                <th className="px-2 py-2 text-right">Left</th>
                <th className="px-2 py-2 text-right">Sick</th>
                <th className="py-2 pl-2 text-right">Other leave</th>
              </tr>
            </thead>
            <tbody>
              {staff.map((s) => {
                const b = balanceOf(s.id);
                return (
                  <tr key={s.id} className="border-b last:border-0">
                    <td className="py-2.5 pr-3">
                      <div className="font-bold text-slate-900">
                        {s.name}
                        {s.id === viewer.id ? " (me)" : ""}
                      </div>
                      {s.jobTitle && <div className="text-xs text-slate-500">{s.jobTitle}</div>}
                    </td>
                    <td className="px-2 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => setEditingAllowance(s)}
                        className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 font-bold text-slate-900 hover:bg-slate-100"
                        title="Change allowance"
                      >
                        {allowanceOf(s.id)}
                        {isCustomAllowance(s.id) ? "" : <span className="text-xs font-normal text-slate-400">(default)</span>}
                        <Pencil size={12} className="text-slate-400" />
                      </button>
                    </td>
                    <td className="px-2 py-2.5 text-right">{b.taken}</td>
                    <td className="px-2 py-2.5 text-right">{b.booked}</td>
                    <td className="px-2 py-2.5 text-right">{b.pending || "—"}</td>
                    <td className={clsx("px-2 py-2.5 text-right font-black", b.remaining < 0 ? "text-red-600" : "text-slate-900")}>{b.remaining}</td>
                    <td className="px-2 py-2.5 text-right">{b.sick || "—"}</td>
                    <td className="py-2.5 pl-2 text-right">{b.otherLeave || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel className="mt-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <SectionTitle title={`All leave, ${year}`} sub="Every request with dates in this year" />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <select aria-label="Staff member" value={filters.person} onChange={(e) => setFilters((f) => ({ ...f, person: e.target.value }))} className="rounded-xl border bg-white px-3 py-2 text-sm">
              <option value="">Everyone</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select aria-label="Status" value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))} className="rounded-xl border bg-white px-3 py-2 text-sm">
              <option value="">Any status</option>
              {(Object.keys(LEAVE_STATUS_LABEL) as LeaveStatus[]).map((s) => (
                <option key={s} value={s}>
                  {LEAVE_STATUS_LABEL[s]}
                </option>
              ))}
            </select>
            <select aria-label="Type" value={filters.type} onChange={(e) => setFilters((f) => ({ ...f, type: e.target.value }))} className="rounded-xl border bg-white px-3 py-2 text-sm">
              <option value="">Any type</option>
              {LEAVE_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <EntryList entries={history} viewer={viewer} today={today} showName empty="No leave matches these filters." />
      </Panel>

      {deciding && <DecideModal entry={deciding.entry} approve={deciding.approve} onClose={() => setDeciding(null)} />}
      {editingAllowance && (
        <AllowanceModal person={editingAllowance} year={year} current={allowanceOf(editingAllowance.id)} onClose={() => setEditingAllowance(null)} />
      )}
    </>
  );
}

function OffList({ entries, empty }: { entries: LeaveEntry[]; empty: string }) {
  if (entries.length === 0) return <p className="mt-4 text-sm text-slate-500">{empty}</p>;
  return (
    <div className="mt-4 divide-y">
      {entries.map((e) => (
        <div key={e.id} className="flex items-center justify-between gap-3 py-2.5">
          <div className="min-w-0">
            <div className="truncate font-bold text-slate-900">{e.userName}</div>
            <div className="text-xs text-slate-500">
              {formatLeaveRange(e.startDate, e.endDate, e.dayPart)} · {formatDays(e.days)}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <CalendarDays size={14} className="text-slate-400" />
            <TypeLabel type={e.leaveType} />
          </div>
        </div>
      ))}
    </div>
  );
}

function DecideModal({ entry, approve, onClose }: { entry: LeaveEntry; approve: boolean; onClose: () => void }) {
  const router = useRouter();
  const notify = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  return (
    <ConfirmDetailModal
      open
      onClose={() => !pending && onClose()}
      title={approve ? `Approve ${entry.userName}'s leave?` : `Reject ${entry.userName}'s leave?`}
      description={approve ? `${entry.userName} gets an email to say it's approved.` : `${entry.userName} gets an email with your reason.`}
      details={[
        { label: "Type", value: LEAVE_TYPE_LABEL[entry.leaveType] },
        { label: "Days", value: formatDays(entry.days) },
        { label: "Dates", value: formatLeaveRange(entry.startDate, entry.endDate, entry.dayPart), fullWidth: true },
        ...(entry.reason ? [{ label: "Their reason", value: entry.reason, fullWidth: true }] : []),
      ]}
      confirmLabel={approve ? "Approve" : "Reject"}
      destructive={!approve}
      pending={pending}
      error={error}
      onConfirm={() => {
        if (!approve && !note.trim()) return setError("Give a reason so they know why.");
        setError(null);
        startTransition(async () => {
          const result = await decideLeaveRequestAction(entry.id, approve, note);
          if (result.error) return setError(result.error);
          notify(approve ? `Leave approved for ${entry.userName}` : `Leave rejected for ${entry.userName}`);
          onClose();
          router.refresh();
        });
      }}
    >
      <label className="block text-sm font-bold">
        {approve ? "Note (optional, sent to them)" : "Reason (sent to them)"}
        {!approve && <span className="text-red-500"> *</span>}
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          maxLength={1000}
          className="mt-2 w-full rounded-xl border px-3 py-2.5 text-sm font-normal"
          placeholder={approve ? "e.g. Enjoy your break" : "e.g. Two people are already off that week"}
        />
      </label>
    </ConfirmDetailModal>
  );
}

function AllowanceModal({ person, year, current, onClose }: { person: LeaveStaff; year: number; current: number; onClose: () => void }) {
  const router = useRouter();
  const notify = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [value, setValue] = useState(String(current));
  return (
    <ConfirmDetailModal
      open
      onClose={() => !pending && onClose()}
      title={`Annual leave for ${person.name}, ${year}`}
      description="Days of annual leave for this calendar year (Monday to Saturday). Half days are allowed."
      confirmLabel="Save"
      pending={pending}
      error={error}
      onConfirm={() => {
        const days = value.trim() === "" ? NaN : Number(value);
        if (!Number.isFinite(days) || days < 0 || days > 366) return setError("Enter a number of days between 0 and 366.");
        setError(null);
        startTransition(async () => {
          const result = await setLeaveAllowanceAction(person.id, year, days);
          if (result.error) return setError(result.error);
          notify(`Allowance saved for ${person.name}`);
          onClose();
          router.refresh();
        });
      }}
    >
      <Field label="Days" required>
        <input value={value} onChange={(e) => setValue(e.target.value)} type="number" inputMode="decimal" min={0} max={366} step="0.5" className={inputClass} />
      </Field>
    </ConfirmDetailModal>
  );
}
