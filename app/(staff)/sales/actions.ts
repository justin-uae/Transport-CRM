"use server";

import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { recordAudit } from "@/lib/audit";
import { londonDateIso } from "@/lib/formatDate";
import { shortDay } from "@/lib/salesPeriod";
import { CURRENCIES } from "@/lib/currencies";

/**
 * Master Admin marks a booking on the Sales report as allocated, for jobs
 * given to a transport company outside the CRM. A record only: no
 * job_allocations row, no offer, no supplier payment (0120_sales_allocation_marks.sql).
 * Each change is also written to the quote's Timeline and the lead's history.
 */

export interface AllocationMarkInput {
  allocatedOn: string;
  companyName: string;
  amount: number;
  currency: string;
  contact: string;
  vehicle: string;
  reference: string;
  notes: string;
}

type Result = { error: string | null };

const clean = (value: string, max: number) => value.trim().slice(0, max) || null;

/** The booking behind a job, checked against the actor's company. */
async function loadBooking(jobId: string) {
  const actor = await requireProfile();
  if (!actor.is_master_admin) return { error: "Only the Master Admin can do this." } as const;

  const supabase = await createClient();
  const { data: job } = await supabase
    .from("jobs")
    .select("id, tenant_id, quotes(id, quote_number, enquiries(lead_id))")
    .eq("id", jobId)
    .eq("tenant_id", actor.tenant_id)
    .maybeSingle();
  const quote = job?.quotes as unknown as { id: string; quote_number: string; enquiries: { lead_id: string | null } | null } | null;
  if (!job || !quote) return { error: "This booking could not be found." } as const;
  return { actor, supabase, job, quote, leadId: quote.enquiries?.lead_id ?? null } as const;
}

async function recordNote(
  booking: Exclude<Awaited<ReturnType<typeof loadBooking>>, { error: string }>,
  event: "allocation_marked" | "allocation_mark_removed",
  detail: string,
  newValue: Record<string, unknown>,
) {
  const { actor, job, quote, leadId } = booking;
  // quote_events has no insert policy for a signed-in user, so the Timeline
  // write goes through the admin client, as reassignQuoteAction does.
  await createAdminClient().from("quote_events").insert({ quote_id: quote.id, event, detail });
  const action = event === "allocation_marked" ? "sales_allocation_marked" : "sales_allocation_mark_removed";
  await recordAudit({ tenantId: actor.tenant_id, actorId: actor.id, action, entityType: "job", entityId: job.id, newValue });
  if (leadId) {
    await recordAudit({ tenantId: actor.tenant_id, actorId: actor.id, action, entityType: "lead", entityId: leadId, newValue });
  }
  revalidatePath("/sales");
  revalidatePath(`/quotes/${quote.id}`);
  if (leadId) revalidatePath(`/leads/${leadId}`);
}

export async function markSaleAllocatedAction(jobId: string, input: AllocationMarkInput): Promise<Result> {
  const booking = await loadBooking(jobId);
  if ("error" in booking) return { error: booking.error ?? null };

  const companyName = clean(input.companyName, 200);
  const currency = input.currency.toUpperCase();
  const amount = Math.round(Number(input.amount) * 100) / 100;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.allocatedOn)) return { error: "Choose the date it was allocated." };
  if (input.allocatedOn > londonDateIso(new Date())) return { error: "The allocated date can't be in the future." };
  if (!companyName) return { error: "Enter the company name." };
  if (!Number.isFinite(amount) || amount < 0) return { error: "Enter the amount paid, or 0 if nothing was paid." };
  if (!CURRENCIES.some((c) => c.code === currency)) return { error: "Choose a currency." };

  const { actor, supabase } = booking;
  const { data: existing } = await supabase.from("sales_allocation_marks").select("id").eq("job_id", jobId).maybeSingle();
  const fields = {
    allocated_on: input.allocatedOn,
    company_name: companyName,
    amount,
    currency,
    contact: clean(input.contact, 200),
    vehicle: clean(input.vehicle, 200),
    reference: clean(input.reference, 100),
    notes: clean(input.notes, 2000),
    updated_by: actor.id,
    updated_at: new Date().toISOString(),
  };
  const { error } = existing
    ? await supabase.from("sales_allocation_marks").update(fields).eq("id", existing.id)
    : await supabase.from("sales_allocation_marks").insert({ ...fields, tenant_id: actor.tenant_id, job_id: jobId, created_by: actor.id });
  if (error) return { error: error.message };

  const summary = [
    `${fields.company_name}, allocated ${shortDay(fields.allocated_on)}`,
    `${currency} ${amount.toFixed(2)} paid`,
    fields.contact && `contact ${fields.contact}`,
    fields.vehicle && `vehicle ${fields.vehicle}`,
    fields.reference && `ref ${fields.reference}`,
    fields.notes && `note: ${fields.notes}`,
  ]
    .filter(Boolean)
    .join(" · ");
  await recordNote(booking, "allocation_marked", `${existing ? "Updated by" : "By"} ${actor.full_name}: ${summary}`, {
    quoteNumber: booking.quote.quote_number,
    summary,
    ...fields,
  });
  return { error: null };
}

export async function removeSaleAllocationMarkAction(jobId: string): Promise<Result> {
  const booking = await loadBooking(jobId);
  if ("error" in booking) return { error: booking.error ?? null };

  const { data: removed, error } = await booking.supabase.from("sales_allocation_marks").delete().eq("job_id", jobId).select("company_name");
  if (error) return { error: error.message };
  if (!removed?.length) return { error: null };

  await recordNote(booking, "allocation_mark_removed", `By ${booking.actor.full_name} (was ${removed[0]!.company_name})`, {
    quoteNumber: booking.quote.quote_number,
  });
  return { error: null };
}
