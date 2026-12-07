"use server";

import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { recordAudit } from "@/lib/audit";
import type { Profile } from "@/lib/supabase/database.types";

/** Who may approve/reject a supplier's additional-service invoice: the same people who forward main invoices (Dispatch) or pay suppliers (Finance). */
async function canReviewAdditionalInvoices(actor: Profile) {
  if (actor.is_master_admin) return true;
  const [canTransfer, canPay] = await Promise.all([
    hasPermission(actor, PERMISSIONS.DISPATCH_TRANSFER_SUPPLIER_INVOICE),
    hasPermission(actor, PERMISSIONS.FINANCE_PAY_SUPPLIERS),
  ]);
  return canTransfer || canPay;
}

/**
 * Approve or reject a supplier's additional-service invoice (0118).
 *
 * Approve writes a positive job_allocation_adjustments row for the invoice
 * amount: Supplier Payments already adds adjustments on top of the main
 * invoice, so the extra shows up in the balance owed (or, if the driver was
 * already paid the extra, settles the balance back to zero) without any
 * other change. The write goes through the admin client because that
 * table's insert policy is bookings.amend-only, while Finance should be able
 * to approve too; access is checked explicitly above it.
 */
export async function reviewSupplierAdditionalInvoiceAction(
  additionalInvoiceId: string,
  decision: "approve" | "reject",
  rejectionReason = "",
) {
  const actor = await requireProfile();
  if (!(await canReviewAdditionalInvoices(actor))) {
    throw new Error("You do not have permission to review supplier invoices.");
  }

  const reason = rejectionReason.trim();
  if (decision === "reject" && !reason) throw new Error("Enter a reason for rejecting this invoice.");

  const admin = createAdminClient();
  const { data: row } = await admin
    .from("job_supplier_additional_invoices")
    .select("id, tenant_id, job_allocation_id, amount, currency, description, status, job_allocations(job_id)")
    .eq("id", additionalInvoiceId)
    .maybeSingle();
  if (!row || row.tenant_id !== actor.tenant_id) throw new Error("Invoice not found.");
  if (row.status !== "submitted") throw new Error("This invoice has already been reviewed.");

  const now = new Date().toISOString();
  let adjustmentId: string | null = null;

  if (decision === "approve") {
    const { data: adjustment, error: adjError } = await admin
      .from("job_allocation_adjustments")
      .insert({
        tenant_id: row.tenant_id,
        job_allocation_id: row.job_allocation_id,
        amount: Number(row.amount),
        reason: `Additional service invoice: ${row.description}`,
        created_by: actor.id,
      })
      .select("id")
      .single();
    if (adjError || !adjustment) throw new Error(adjError?.message ?? "Could not record the adjustment.");
    adjustmentId = adjustment.id;
  }

  // Only flip a row that is still 'submitted', so two reviewers clicking at
  // once can't both approve (and double the adjustment).
  const { data: updated, error } = await admin
    .from("job_supplier_additional_invoices")
    .update({
      status: decision === "approve" ? "approved" : "rejected",
      reviewed_by: actor.id,
      reviewed_at: now,
      rejection_reason: decision === "reject" ? reason : null,
      adjustment_id: adjustmentId,
      updated_at: now,
    })
    .eq("id", row.id)
    .eq("status", "submitted")
    .select("id");
  if (error || !updated || updated.length === 0) {
    if (adjustmentId) await admin.from("job_allocation_adjustments").delete().eq("id", adjustmentId);
    throw new Error(error?.message ?? "This invoice has already been reviewed.");
  }

  await recordAudit({
    tenantId: actor.tenant_id,
    actorId: actor.id,
    action: decision === "approve" ? "supplier_additional_invoice_approved" : "supplier_additional_invoice_rejected",
    entityType: "job_allocation",
    entityId: row.job_allocation_id,
    reason: decision === "reject" ? reason : undefined,
    newValue: { additional_invoice_id: row.id, amount: row.amount, currency: row.currency, description: row.description },
  });

  const jobId = (row.job_allocations as unknown as { job_id: string } | null)?.job_id;
  revalidatePath("/dispatch");
  if (jobId) revalidatePath(`/dispatch/${jobId}`);
  revalidatePath("/accounting/supplier-payments");
  revalidatePath("/supplier/dashboard", "layout");
}
