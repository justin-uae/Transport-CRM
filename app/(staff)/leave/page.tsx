import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { londonDateIso } from "@/lib/formatDate";
import { addDays, DEFAULT_ANNUAL_ALLOWANCE, type LeaveEntry } from "@/lib/leave";
import { LeavePage, type LeaveStaff } from "@/components/pages/LeavePage";
import type { LeaveRequest } from "@/lib/supabase/database.types";

const SELECT = "id, user_id, leave_type, start_date, end_date, day_part, days, reason, status, reviewed_by, reviewed_at, review_note, created_by, created_at";

/**
 * People -> Leave. Everyone asks for time off here and sees their own
 * requests and annual-leave balance; the Master Admin also gets the
 * approvals queue, who's off, every person's balance and the history.
 * RLS (0121_leave_requests.sql) already limits rows to the viewer's own
 * unless they're the Master Admin.
 */
export default async function LeaveRoutePage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const params = await searchParams;
  const profile = await requireProfile();
  const isMasterAdmin = profile.is_master_admin;
  const supabase = await createClient();

  const today = londonDateIso(new Date());
  const thisYear = Number(today.slice(0, 4));
  const askedYear = Number(params.year);
  const year = Number.isInteger(askedYear) && askedYear >= thisYear - 5 && askedYear <= thisYear + 1 ? askedYear : thisYear;

  // The chosen year, anything still waiting, and the next few weeks (which
  // can run into next year in December).
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const soon = addDays(today, 45);
  let requestsQuery = supabase
    .from("leave_requests")
    .select(SELECT)
    .eq("tenant_id", profile.tenant_id)
    .or(`and(start_date.lte.${yearEnd},end_date.gte.${yearStart}),status.eq.pending,and(end_date.gte.${today},start_date.lte.${soon})`)
    .order("start_date", { ascending: false });
  if (!isMasterAdmin) requestsQuery = requestsQuery.eq("user_id", profile.id);

  let allowancesQuery = supabase.from("leave_allowances").select("user_id, annual_days").eq("tenant_id", profile.tenant_id).eq("year", year);
  if (!isMasterAdmin) allowancesQuery = allowancesQuery.eq("user_id", profile.id);

  const [requestsResult, allowancesResult, staffResult] = await Promise.all([
    requestsQuery,
    allowancesQuery,
    isMasterAdmin
      ? supabase.from("profiles").select("id, full_name, job_title, status").eq("tenant_id", profile.tenant_id).order("full_name")
      : Promise.resolve({ data: null, error: null }),
  ]);

  // Before 0121 is applied the tables don't exist yet — show the page with
  // a notice instead of an error.
  const missingTable = [requestsResult.error, allowancesResult.error].some((e) => e && /leave_(requests|allowances)/.test(e.message));

  const people = (staffResult.data ?? []) as { id: string; full_name: string; job_title: string | null; status: string }[];
  const names = new Map<string, string>(people.map((p) => [p.id, p.full_name]));
  names.set(profile.id, profile.full_name);

  const rows = (requestsResult.data ?? []) as Pick<LeaveRequest, "id" | "user_id" | "leave_type" | "start_date" | "end_date" | "day_part" | "days" | "reason" | "status" | "reviewed_by" | "reviewed_at" | "review_note" | "created_by" | "created_at">[];

  // A non-admin's own requests can be decided by someone whose profile they
  // can still read (profiles are tenant-visible), so look up any missing names.
  const missing = [...new Set(rows.flatMap((r) => [r.reviewed_by, r.user_id]).filter((id): id is string => !!id && !names.has(id)))];
  if (missing.length) {
    const { data } = await supabase.from("profiles").select("id, full_name").in("id", missing);
    for (const p of data ?? []) names.set(p.id, p.full_name);
  }

  const entries: LeaveEntry[] = rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    userName: names.get(r.user_id) ?? "Former staff member",
    leaveType: r.leave_type,
    startDate: r.start_date,
    endDate: r.end_date,
    dayPart: r.day_part,
    days: Number(r.days),
    reason: r.reason,
    status: r.status,
    reviewedByName: r.reviewed_by ? (names.get(r.reviewed_by) ?? "Master Admin") : null,
    reviewedAt: r.reviewed_at,
    reviewNote: r.review_note,
    createdAt: r.created_at,
    addedByAdmin: !!r.created_by && r.created_by !== r.user_id,
  }));

  const allowances: Record<string, number> = {};
  for (const a of allowancesResult.data ?? []) allowances[a.user_id] = Number(a.annual_days);

  // Everyone active (plus anyone with leave on show) for the admin's lists.
  const staff: LeaveStaff[] = isMasterAdmin
    ? people
        .filter((p) => p.status === "active" || p.status === "invited" || entries.some((e) => e.userId === p.id))
        .map((p) => ({ id: p.id, name: p.full_name, jobTitle: p.job_title }))
    : [{ id: profile.id, name: profile.full_name, jobTitle: profile.job_title }];

  return (
    <LeavePage
      viewer={{ id: profile.id, name: profile.full_name, isMasterAdmin }}
      entries={entries}
      staff={staff}
      allowances={allowances}
      defaultAllowance={DEFAULT_ANNUAL_ALLOWANCE}
      year={year}
      thisYear={thisYear}
      today={today}
      tablesMissing={missingTable}
    />
  );
}
