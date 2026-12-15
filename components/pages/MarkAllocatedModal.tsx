"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDetailModal } from "@/components/ui/ConfirmDetailModal";
import { DatePicker } from "@/components/ui/DatePicker";
import { useToast } from "@/components/ui/Toast";
import { CURRENCIES } from "@/lib/currencies";
import { shortDay } from "@/lib/salesPeriod";
import type { SaleRow } from "@/lib/salesReport";
import { markSaleAllocatedAction, removeSaleAllocationMarkAction } from "@/app/(staff)/sales/actions";

const inputClass = "w-full rounded-xl border bg-white px-3 py-2.5 text-sm";

/**
 * Master Admin records that a booking was allocated outside the CRM. Only a
 * mark for the Sales report: no driver is offered the job and nothing
 * changes on Dispatch. Saved to the quote's Timeline and the lead's history.
 */
export function MarkAllocatedModal({
  sale,
  today,
  companyNames,
  onClose,
}: {
  sale: SaleRow;
  today: string;
  companyNames: string[];
  onClose: () => void;
}) {
  const router = useRouter();
  const notify = useToast();
  const listId = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const mark = sale.mark;
  const [form, setForm] = useState({
    allocatedOn: mark?.allocatedOn ?? today,
    companyName: mark?.companyName ?? "",
    amount: mark ? String(mark.amount) : "",
    currency: mark?.currency ?? (CURRENCIES.some((c) => c.code === sale.currency) ? sale.currency : "EUR"),
    contact: mark?.contact ?? "",
    vehicle: mark?.vehicle ?? "",
    reference: mark?.reference ?? "",
    notes: mark?.notes ?? "",
  });
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  function run(action: () => Promise<{ error: string | null }>, done: string) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.error) {
        setError(result.error);
        return;
      }
      notify(done);
      onClose();
      router.refresh();
    });
  }

  function save() {
    const amount = form.amount.trim() === "" ? NaN : Number(form.amount);
    if (!form.companyName.trim()) return setError("Enter the company name.");
    if (!Number.isFinite(amount) || amount < 0) return setError("Enter the amount paid, or 0 if nothing was paid.");
    run(() => markSaleAllocatedAction(sale.jobId, { ...form, amount }), `${sale.quoteNumber} marked as allocated`);
  }

  if (confirmRemove) {
    return (
      <ConfirmDetailModal
        open
        onClose={() => !pending && setConfirmRemove(false)}
        title="Remove the allocated mark?"
        description={`${sale.quoteNumber} goes back to Not allocated on the Sales report. The removal is noted on the quote and the lead.`}
        destructive
        pending={pending}
        error={error}
        confirmLabel="Remove mark"
        cancelLabel="Back"
        onConfirm={() => run(() => removeSaleAllocationMarkAction(sale.jobId), `Mark removed from ${sale.quoteNumber}`)}
      />
    );
  }

  return (
    <ConfirmDetailModal
      open
      onClose={() => !pending && onClose()}
      title={mark ? "Edit allocated mark" : "Mark as allocated"}
      description="For a booking given to a company outside the CRM. This only marks it on the Sales report: no driver is offered the job and Dispatch doesn't change. It is noted on the quote and the lead."
      details={[
        { label: "Booking", value: sale.quoteNumber },
        { label: "Sold on", value: shortDay(sale.day) },
        { label: "Customer", value: sale.customer, fullWidth: true },
        { label: "Journey", value: sale.pickup ? `${sale.pickup} → ${sale.destination}` : "—", fullWidth: true },
      ]}
      pending={pending}
      error={error}
      confirmLabel={mark ? "Save changes" : "Mark as allocated"}
      onConfirm={save}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Date allocated" required>
          <DatePicker
            value={form.allocatedOn}
            onChange={(day) => set("allocatedOn")(day > today ? today : day)}
            className="flex w-full items-center justify-between gap-2 rounded-xl border bg-white px-3 py-2.5 text-sm"
          />
        </Field>
        <Field label="Company name" required>
          <input
            value={form.companyName}
            onChange={(e) => set("companyName")(e.target.value)}
            list={listId}
            maxLength={200}
            placeholder="Transport company"
            className={inputClass}
          />
          <datalist id={listId}>
            {companyNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Field>
        <Field label="Amount paid to the company" required>
          <div className="flex gap-2">
            <select
              aria-label="Currency"
              value={form.currency}
              onChange={(e) => set("currency")(e.target.value)}
              className="shrink-0 rounded-xl border bg-white px-2 py-2.5 text-sm"
            >
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code}
                </option>
              ))}
            </select>
            <input
              value={form.amount}
              onChange={(e) => set("amount")(e.target.value)}
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
              placeholder="0.00"
              className={`${inputClass} min-w-0`}
            />
          </div>
        </Field>
        <Field label="Driver or contact">
          <input value={form.contact} onChange={(e) => set("contact")(e.target.value)} maxLength={200} placeholder="Name, phone" className={inputClass} />
        </Field>
        <Field label="Vehicle">
          <input value={form.vehicle} onChange={(e) => set("vehicle")(e.target.value)} maxLength={200} placeholder="e.g. 50-seat coach" className={inputClass} />
        </Field>
        <Field label="Reference or invoice no.">
          <input value={form.reference} onChange={(e) => set("reference")(e.target.value)} maxLength={100} className={inputClass} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Note">
            <textarea value={form.notes} onChange={(e) => set("notes")(e.target.value)} maxLength={2000} rows={2} className={inputClass} />
          </Field>
        </div>
      </div>
      <p className="mt-3 text-xs text-slate-500">
        The amount is used as the driver cost for net margin. If a driver accepts this booking in the CRM later, that allocation is used instead.
      </p>
      {mark && (
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            setError(null);
            setConfirmRemove(true);
          }}
          className="mt-3 text-sm font-bold text-red-600 hover:underline disabled:opacity-60"
        >
          Remove mark
        </button>
      )}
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
