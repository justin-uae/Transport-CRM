"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast";
import { createClient } from "@/lib/supabase/client";
import { formatDateTime } from "@/lib/formatDate";
import { submitSupplierAdditionalInvoiceAction, withdrawSupplierAdditionalInvoiceAction } from "./actions";
import type { AdditionalInvoiceItem } from "@/components/pages/AdditionalInvoicesList";
import type { SupplierAdditionalInvoiceStatus } from "@/lib/supabase/database.types";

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
 * Supplier-side: invoice extra services done on this job (extra hours,
 * extra stop, waiting time...) on top of the main invoice. Each one is
 * reviewed by the office before it's added to what they're owed.
 */
export function AdditionalInvoiceSection({
  allocationId,
  supplierId,
  currency,
  hasMainInvoice,
  canSubmit,
  invoices,
}: {
  allocationId: string;
  supplierId: string;
  currency: string;
  hasMainInvoice: boolean;
  /** Job is confirmed or completed. */
  canSubmit: boolean;
  invoices: AdditionalInvoiceItem[];
}) {
  const notify = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [formKey, setFormKey] = useState(0);

  if (!canSubmit && invoices.length === 0) return null;

  function reset() {
    setAmount("");
    setDescription("");
    setNotes("");
    setFile(null);
    setFormKey((k) => k + 1);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const value = Number(amount);
    if (!amount.trim() || !Number.isFinite(value) || value <= 0) {
      notify("Enter an amount greater than zero.");
      return;
    }
    if (!description.trim()) {
      notify("Describe the additional service.");
      return;
    }
    if (!file) {
      notify("Attach your invoice file.");
      return;
    }

    startTransition(async () => {
      const supabase = createClient();
      const path = `${supplierId}/additional/${crypto.randomUUID()}-${file.name}`;
      const { error: uploadError } = await supabase.storage.from("job-invoices").upload(path, file);
      if (uploadError) {
        notify(uploadError.message);
        return;
      }
      try {
        await submitSupplierAdditionalInvoiceAction(allocationId, {
          amount: value,
          description,
          notes,
          storagePath: path,
          fileName: file.name,
        });
        notify("Additional invoice submitted for approval");
        reset();
        setOpen(false);
        router.refresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : "Could not submit the invoice.");
      }
    });
  }

  function withdraw(id: string) {
    startTransition(async () => {
      try {
        await withdrawSupplierAdditionalInvoiceAction(id);
        notify("Additional invoice withdrawn");
        router.refresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : "Could not withdraw the invoice.");
      }
    });
  }

  return (
    <div className="mt-4 space-y-2 border-t pt-4">
      <div className="text-xs font-black uppercase tracking-wide text-slate-400">Additional service invoices</div>
      <p className="text-xs text-slate-500">
        Did extra work on this job (extra hours, an extra stop, waiting time)? Upload a separate invoice for it here. The office
        reviews it before it&apos;s added to your payment.
      </p>

      {invoices.map((inv) => (
        <div key={inv.id} className="rounded-xl border px-4 py-3 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <b>{money(inv.amount, inv.currency)}</b>
              <span className="text-slate-600"> · {inv.description}</span>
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
                View invoice
              </a>
            ) : (
              <span className="text-xs text-slate-400">{inv.file_name}</span>
            )}
            {inv.status === "submitted" && (
              <button
                type="button"
                disabled={pending}
                onClick={() => withdraw(inv.id)}
                className="ml-auto text-xs font-bold text-red-600 hover:underline disabled:opacity-60"
              >
                Withdraw
              </button>
            )}
          </div>
        </div>
      ))}

      {canSubmit &&
        (!hasMainInvoice ? (
          <p className="rounded-xl bg-slate-50 p-3 text-xs font-semibold text-slate-500">
            Upload your main invoice for this job first, then you can add additional service invoices.
          </p>
        ) : !open ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-lg border border-primary-200 px-3 py-2 text-xs font-bold text-primary-600 hover:bg-primary-50"
          >
            + Add additional invoice
          </button>
        ) : (
          <form key={formKey} onSubmit={submit} className="space-y-2 rounded-xl border bg-slate-50 p-3">
            <div className="flex flex-wrap gap-2">
              <label className="w-36 text-xs font-bold text-slate-600">
                Amount ({currency})
                <input
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  type="number"
                  min={0}
                  step="0.01"
                  className="mt-1 w-full rounded-lg border bg-white px-3 py-2 text-sm font-normal"
                />
              </label>
              <label className="min-w-[12rem] flex-1 text-xs font-bold text-slate-600">
                Additional service
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g. 2 extra hours waiting at venue"
                  className="mt-1 w-full rounded-lg border bg-white px-3 py-2 text-sm font-normal"
                />
              </label>
            </div>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Notes (optional)"
              className="w-full rounded-lg border bg-white px-3 py-2 text-sm"
            />
            <input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-xs" />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={pending}
                className="rounded-lg bg-primary-500 px-3 py-2 text-xs font-bold text-white disabled:opacity-60"
              >
                {pending ? "Submitting…" : "Submit for approval"}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  reset();
                  setOpen(false);
                }}
                className="rounded-lg border bg-white px-3 py-2 text-xs font-bold text-slate-600"
              >
                Cancel
              </button>
            </div>
          </form>
        ))}
    </div>
  );
}
