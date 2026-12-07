"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast";
import { ConfirmDetailModal } from "@/components/ui/ConfirmDetailModal";
import { formatDateTime } from "@/lib/formatDate";
import { reviewSupplierAdditionalInvoiceAction } from "@/app/(staff)/dispatch/additionalInvoiceActions";
import type { SupplierAdditionalInvoiceStatus } from "@/lib/supabase/database.types";

export interface AdditionalInvoiceItem {
  id: string;
  amount: number;
  currency: string;
  description: string;
  notes: string | null;
  file_name: string;
  status: SupplierAdditionalInvoiceStatus;
  rejection_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
  /** Signed URL for the file, resolved server-side. */
  url: string | null;
}

const STATUS_STYLE: Record<SupplierAdditionalInvoiceStatus, string> = {
  submitted: "bg-amber-50 text-amber-700",
  approved: "bg-emerald-50 text-emerald-700",
  rejected: "bg-red-50 text-red-700",
};

const STATUS_LABEL: Record<SupplierAdditionalInvoiceStatus, string> = {
  submitted: "Awaiting approval",
  approved: "Approved",
  rejected: "Rejected",
};

function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);
}

/**
 * Staff view of a supplier's additional-service invoices for one job
 * allocation, used on Dispatch job detail and Supplier Payments. Approving
 * adds the amount to what's owed to the supplier.
 */
export function AdditionalInvoicesList({
  invoices,
  canReview,
  supplierName,
}: {
  invoices: AdditionalInvoiceItem[];
  canReview: boolean;
  supplierName?: string | null;
}) {
  const router = useRouter();
  const notify = useToast();
  const [pending, startTransition] = useTransition();
  const [approveTarget, setApproveTarget] = useState<AdditionalInvoiceItem | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdditionalInvoiceItem | null>(null);
  const [reason, setReason] = useState("");
  const [modalError, setModalError] = useState<string | null>(null);

  if (invoices.length === 0) return null;

  function review(item: AdditionalInvoiceItem, decision: "approve" | "reject") {
    startTransition(async () => {
      try {
        await reviewSupplierAdditionalInvoiceAction(item.id, decision, reason);
        notify(decision === "approve" ? "Additional invoice approved and added to the amount owed" : "Additional invoice rejected");
        setApproveTarget(null);
        setRejectTarget(null);
        router.refresh();
      } catch (err) {
        setModalError(err instanceof Error ? err.message : "Could not review this invoice.");
      }
    });
  }

  return (
    <div className="mt-3 space-y-2 border-t pt-3">
      <div className="text-xs font-black uppercase tracking-wide text-primary-500">Additional service invoices</div>
      {invoices.map((inv) => (
        <div key={inv.id} className="rounded-xl border px-4 py-3 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <b>{money(inv.amount, inv.currency)}</b>
              <span className="text-slate-600"> · {inv.description}</span>
              {inv.notes && <div className="text-xs text-slate-500">{inv.notes}</div>}
              <div className="text-xs text-slate-400">Submitted {formatDateTime(inv.created_at)}</div>
              {inv.status === "rejected" && inv.rejection_reason && (
                <div className="mt-1 text-xs font-semibold text-red-600">Reason: {inv.rejection_reason}</div>
              )}
            </div>
            <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${STATUS_STYLE[inv.status]}`}>{STATUS_LABEL[inv.status]}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {inv.url ? (
              <a href={inv.url} target="_blank" rel="noreferrer" className="text-xs font-bold text-primary-600">
                View file
              </a>
            ) : (
              <span className="text-xs text-slate-400">{inv.file_name}</span>
            )}
            {canReview && inv.status === "submitted" && (
              <div className="ml-auto flex gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setModalError(null);
                    setReason("");
                    setRejectTarget(inv);
                  }}
                  className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-bold text-red-600 hover:bg-red-50 disabled:opacity-60"
                >
                  Reject
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setModalError(null);
                    setApproveTarget(inv);
                  }}
                  className="rounded-lg bg-primary-500 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-60"
                >
                  Approve
                </button>
              </div>
            )}
          </div>
        </div>
      ))}

      {approveTarget && (
        <ConfirmDetailModal
          open
          onClose={() => !pending && setApproveTarget(null)}
          title="Approve this additional invoice?"
          description="The amount is added to what's owed to the supplier on Supplier Payments. If the driver was already paid this extra, the balance simply settles."
          pending={pending}
          error={modalError}
          details={[
            { label: "Supplier", value: supplierName ?? "—" },
            { label: "Service", value: approveTarget.description },
            { label: "Amount", value: money(approveTarget.amount, approveTarget.currency) },
          ]}
          confirmLabel="Approve invoice"
          onConfirm={() => review(approveTarget, "approve")}
        />
      )}
      {rejectTarget && (
        <ConfirmDetailModal
          open
          onClose={() => !pending && setRejectTarget(null)}
          title="Reject this additional invoice?"
          description="The supplier will see the reason and can upload a corrected one."
          pending={pending}
          error={modalError}
          destructive
          details={[
            { label: "Service", value: rejectTarget.description },
            { label: "Amount", value: money(rejectTarget.amount, rejectTarget.currency) },
          ]}
          confirmLabel="Reject invoice"
          onConfirm={() => review(rejectTarget, "reject")}
        >
          <label className="block text-sm font-bold">
            Reason (required)
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
            />
          </label>
        </ConfirmDetailModal>
      )}
    </div>
  );
}
