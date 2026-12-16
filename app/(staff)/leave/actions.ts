"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireProfile } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { sendTemplatedEmail } from "@/lib/emailTemplates";
import { londonDateIso } from "@/lib/formatDate";
import {
  addDays,
  countLeaveDays,
  formatDays,
  formatLeaveRange,
  isIsoDate,
  LEAVE_TYPE_LABEL,
  rangesOverlap,
} from "@/lib/leave";
import type { LeaveDayPart, LeaveType } from "@/lib/supabase/database.types";

/**
 * Leave requests (0121_leave_requests.sql). Every write goes through the
 * admin client after the checks below, so the rules live in one place:
 *  - anyone signed in can ask for leave for themselves; it starts pending;
 *  - only the Master Admin approves, rejects, records leave for someone
 *    else (saved as approved) or sets yearly allowances;
 *  - a person can cancel their own request while it's pending, or once
 *    approved as long as it hasn't started yet.
 */

export interface LeaveRequestInput {
  /** Someone else's id — Master Admin only. Omit for yourself. */
  userId?: string | null;
  leaveType: LeaveType;
  startDate: string;
  endDate: string;
  dayPart: LeaveDayPart;
  reason: string;
}

type Result = { error: string | null };

const LEAVE_TYPES: LeaveType[] = ["annual", "sick", "unpaid", "compassionate", "other"];
const DAY_PARTS: LeaveDayPart[] = ["full", "am", "pm"];
const MAX_PAST_DAYS = 90;
const MAX_FUTURE_DAYS = 400;
const MAX_LENGTH_DAYS = 120;

function appLink(path: string): string {
  return `${process.env.NEXT_PUBLIC_APP_URL ?? ""}${path}`;
}

function refresh() {
  revalidatePath("/leave");
  // The sidebar's pending badge is computed in the staff layout.
  revalidatePath("/", "layout");
}

export async function submitLeaveRequestAction(input: LeaveRequestInput): Promise<Result> {
  const actor = await requireProfile();
  const targetId = input.userId && input.userId !== actor.id ? input.userId : actor.id;
  const forSomeoneElse = targetId !== actor.id;
  if (forSomeoneElse && !actor.is_master_admin) return { error: "Only the Master Admin can add leave for someone else." };

  if (!LEAVE_TYPES.includes(input.leaveType)) return { error: "Choose a type of leave." };
  if (!isIsoDate(input.startDate) || !isIsoDate(input.endDate)) return { error: "Choose the first and last day." };
  if (input.endDate < input.startDate) return { error: "The last day can't be before the first day." };
  const dayPart: LeaveDayPart = input.startDate === input.endDate && DAY_PARTS.includes(input.dayPart) ? input.dayPart : "full";

  const today = londonDateIso(new Date());
  if (input.startDate < addDays(today, -MAX_PAST_DAYS)) return { error: `Leave can be added up to ${MAX_PAST_DAYS} days back.` };
  if (input.endDate > addDays(today, MAX_FUTURE_DAYS)) return { error: "That's too far ahead. Ask for leave within the next year." };
  if (input.endDate > addDays(input.startDate, MAX_LENGTH_DAYS)) return { error: `One request can cover up to ${MAX_LENGTH_DAYS} days. Split longer leave into parts.` };

  const days = countLeaveDays(input.startDate, input.endDate, dayPart);
  if (days <= 0) return { error: "Those dates are all Sundays, which aren't working days." };

  const reason = input.reason.trim().slice(0, 1000);
  if (input.leaveType === "other" && !reason) return { error: "Say what the leave is for." };

  const admin = createAdminClient();
  const { data: target } = await admin
    .from("profiles")
    .select("id, full_name, email, tenant_id, status")
    .eq("id", targetId)
    .eq("tenant_id", actor.tenant_id)
    .maybeSingle();
  if (!target) return { error: "Staff member not found." };

  // No two live requests for the same day, except a morning and an
  // afternoon half day.
  const { data: existing } = await admin
    .from("leave_requests")
    .select("start_date, end_date, day_part")
    .eq("user_id", targetId)
    .in("status", ["pending", "approved"])
    .lte("start_date", input.endDate)
    .gte("end_date", input.startDate);
  const clash = (existing ?? []).find((r) => {
    if (!rangesOverlap(r.start_date, r.end_date, input.startDate, input.endDate)) return false;
    const bothHalves = r.day_part !== "full" && dayPart !== "full" && r.day_part !== dayPart && r.start_date === input.startDate;
    return !bothHalves;
  });
  if (clash) {
    const whose = forSomeoneElse ? `${target.full_name} already has` : "You already have";
    return { error: `${whose} leave booked or waiting on ${formatLeaveRange(clash.start_date, clash.end_date, clash.day_part)}.` };
  }

  // The Master Admin is the approver, so leave they add (for anyone,
  // themselves included) is approved straight away.
  const approvedNow = actor.is_master_admin;
  const now = new Date().toISOString();
  const { data: created, error } = await admin
    .from("leave_requests")
    .insert({
      tenant_id: actor.tenant_id,
      user_id: targetId,
      leave_type: input.leaveType,
      start_date: input.startDate,
      end_date: input.endDate,
      day_part: dayPart,
      days,
      reason: reason || null,
      status: approvedNow ? "approved" : "pending",
      reviewed_by: approvedNow ? actor.id : null,
      reviewed_at: approvedNow ? now : null,
      created_by: actor.id,
    })
    .select("id")
    .single();
  if (error || !created) return { error: error?.message ?? "Couldn't save the request." };

  const dates = formatLeaveRange(input.startDate, input.endDate, dayPart);
  await recordAudit({
    tenantId: actor.tenant_id,
    actorId: actor.id,
    action: approvedNow ? (forSomeoneElse ? "leave_recorded" : "leave_added") : "leave_requested",
    entityType: "leave_request",
    entityId: created.id,
    newValue: { userId: targetId, staff: target.full_name, type: input.leaveType, dates, days, reason: reason || null },
  });

  if (!approvedNow) {
    const { data: masterAdmins } = await admin
      .from("profiles")
      .select("email, full_name")
      .eq("tenant_id", actor.tenant_id)
      .eq("is_master_admin", true)
      .eq("status", "active");
    for (const ma of masterAdmins ?? []) {
      if (!ma.email) continue;
      await sendTemplatedEmail(admin, {
        tenantId: actor.tenant_id,
        key: "leave_requested",
        to: ma.email,
        variables: {
          admin_name: ma.full_name ?? "there",
          staff_name: target.full_name,
          leave_type: LEAVE_TYPE_LABEL[input.leaveType],
          dates,
          days: formatDays(days),
          reason: reason || "No reason given",
          link: appLink("/leave"),
        },
      });
    }
  }

  refresh();
  return { error: null };
}

export async function decideLeaveRequestAction(requestId: string, approve: boolean, note: string): Promise<Result> {
  const actor = await requireProfile();
  if (!actor.is_master_admin) return { error: "Only the Master Admin can approve or reject leave." };

  const admin = createAdminClient();
  const { data: request } = await admin
    .from("leave_requests")
    .select("id, user_id, leave_type, start_date, end_date, day_part, days, status")
    .eq("id", requestId)
    .eq("tenant_id", actor.tenant_id)
    .maybeSingle();
  if (!request) return { error: "Request not found." };
  if (request.status !== "pending") return { error: "This request has already been decided or cancelled." };

  const trimmedNote = note.trim().slice(0, 1000);
  if (!approve && !trimmedNote) return { error: "Give a reason so they know why." };

  const status = approve ? "approved" : "rejected";
  const { data: updated, error } = await admin
    .from("leave_requests")
    .update({ status, reviewed_by: actor.id, reviewed_at: new Date().toISOString(), review_note: trimmedNote || null, updated_at: new Date().toISOString() })
    .eq("id", requestId)
    .eq("status", "pending")
    .select("id");
  if (error) return { error: error.message };
  if (!updated?.length) return { error: "This request has already been decided or cancelled." };

  const dates = formatLeaveRange(request.start_date, request.end_date, request.day_part);
  const { data: requester } = await admin.from("profiles").select("email, full_name").eq("id", request.user_id).maybeSingle();

  await recordAudit({
    tenantId: actor.tenant_id,
    actorId: actor.id,
    action: approve ? "leave_approved" : "leave_rejected",
    entityType: "leave_request",
    entityId: request.id,
    newValue: { userId: request.user_id, staff: requester?.full_name ?? null, dates, days: Number(request.days), note: trimmedNote || null },
  });

  if (requester?.email) {
    await sendTemplatedEmail(admin, {
      tenantId: actor.tenant_id,
      key: "leave_decided",
      to: requester.email,
      variables: {
        staff_name: requester.full_name ?? "there",
        leave_type: LEAVE_TYPE_LABEL[request.leave_type as LeaveType].toLowerCase(),
        dates,
        days: formatDays(Number(request.days)),
        decision: status,
        decided_by: actor.full_name ?? "the Master Admin",
        decision_note: trimmedNote ? `Note: ${trimmedNote}` : "",
        link: appLink("/leave"),
      },
    });
  }

  refresh();
  return { error: null };
}

export async function cancelLeaveRequestAction(requestId: string): Promise<Result> {
  const actor = await requireProfile();
  const admin = createAdminClient();
  const { data: request } = await admin
    .from("leave_requests")
    .select("id, user_id, start_date, end_date, day_part, days, status")
    .eq("id", requestId)
    .eq("tenant_id", actor.tenant_id)
    .maybeSingle();
  if (!request) return { error: "Request not found." };

  const own = request.user_id === actor.id;
  if (!own && !actor.is_master_admin) return { error: "You can only cancel your own leave." };
  if (request.status !== "pending" && request.status !== "approved") return { error: "This request is already closed." };
  const today = londonDateIso(new Date());
  if (request.status === "approved" && !actor.is_master_admin && request.start_date <= today) {
    return { error: "This leave has already started. Ask the Master Admin to change it." };
  }

  const { error } = await admin
    .from("leave_requests")
    .update({ status: "cancelled", cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", requestId)
    .in("status", ["pending", "approved"]);
  if (error) return { error: error.message };

  await recordAudit({
    tenantId: actor.tenant_id,
    actorId: actor.id,
    action: "leave_cancelled",
    entityType: "leave_request",
    entityId: request.id,
    previousValue: { status: request.status },
    newValue: { userId: request.user_id, dates: formatLeaveRange(request.start_date, request.end_date, request.day_part), days: Number(request.days) },
  });

  refresh();
  return { error: null };
}

export async function setLeaveAllowanceAction(userId: string, year: number, annualDays: number): Promise<Result> {
  const actor = await requireProfile();
  if (!actor.is_master_admin) return { error: "Only the Master Admin can change allowances." };
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return { error: "Invalid year." };
  if (!Number.isFinite(annualDays) || annualDays < 0 || annualDays > 366) return { error: "Enter a number of days between 0 and 366." };
  const days = Math.round(annualDays * 2) / 2;

  const admin = createAdminClient();
  const { data: target } = await admin.from("profiles").select("id, full_name").eq("id", userId).eq("tenant_id", actor.tenant_id).maybeSingle();
  if (!target) return { error: "Staff member not found." };

  const { error } = await admin.from("leave_allowances").upsert(
    { tenant_id: actor.tenant_id, user_id: userId, year, annual_days: days, updated_by: actor.id, updated_at: new Date().toISOString() },
    { onConflict: "user_id,year" },
  );
  if (error) return { error: error.message };

  await recordAudit({
    tenantId: actor.tenant_id,
    actorId: actor.id,
    action: "leave_allowance_set",
    entityType: "profile",
    entityId: userId,
    newValue: { staff: target.full_name, year, annualDays: days },
  });

  refresh();
  return { error: null };
}
