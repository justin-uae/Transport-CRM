"use client";

import { useState, useTransition } from "react";
import { useToast } from "@/components/ui/Toast";
import { ConfirmDetailModal } from "@/components/ui/ConfirmDetailModal";
import { amendBookingAction, type AmendBookingInput, type AmendBookingLegEdit } from "@/app/(staff)/quotes/actions";
import type { QuoteStatus, JobStatus } from "@/lib/supabase/database.types";

export interface EditableLeg {
  id: string;
  sequence: number;
  pickupAddress: string;
  destinationAddress: string;
  pickupDate: string | null;
  pickupTime: string | null;
  passengerCount: number | null;
  luggageCount: number | null;
  specialRequirements: string | null;
}

// Editable from a fresh draft right through to paid — only a dead-end quote
// status, or a job every supplier has marked completed, closes it off. See
// UNEDITABLE_QUOTE_STATUSES in app/(staff)/quotes/actions.ts — the server
// action is the authoritative check, this just mirrors it so the button
// doesn't render somewhere it would only fail.
const UNEDITABLE_QUOTE_STATUSES: QuoteStatus[] = ["rejected", "expired", "cancelled"];
/** Not accepted yet — the edit goes out as an updated version of the same quote. */
const QUOTE_STAGE_STATUSES: QuoteStatus[] = ["draft", "sent", "viewed"];

interface LegDraft {
  pickupAddress: string;
  destinationAddress: string;
  pickupDate: string;
  pickupTime: string;
  passengerCount: string;
  luggageCount: string;
  specialRequirements: string;
}

function draftFromLeg(leg: EditableLeg): LegDraft {
  return {
    pickupAddress: leg.pickupAddress ?? "",
    destinationAddress: leg.destinationAddress ?? "",
    pickupDate: leg.pickupDate ?? "",
    pickupTime: leg.pickupTime ?? "",
    passengerCount: leg.passengerCount != null ? String(leg.passengerCount) : "",
    luggageCount: leg.luggageCount != null ? String(leg.luggageCount) : "",
    specialRequirements: leg.specialRequirements ?? "",
  };
}

/** Only the fields that differ from the saved leg — what amendBookingAction expects. */
function legChanges(leg: EditableLeg, d: LegDraft): AmendBookingLegEdit["changes"] {
  const c: AmendBookingLegEdit["changes"] = {};
  if (d.pickupAddress !== leg.pickupAddress) c.pickupAddress = d.pickupAddress;
  if (d.destinationAddress !== leg.destinationAddress) c.destinationAddress = d.destinationAddress;
  if (d.pickupDate !== (leg.pickupDate ?? "")) c.pickupDate = d.pickupDate || null;
  if (d.pickupTime !== (leg.pickupTime ?? "")) c.pickupTime = d.pickupTime || null;
  const passengers = d.passengerCount === "" ? null : Number(d.passengerCount);
  if (passengers !== leg.passengerCount) c.passengerCount = passengers;
  const luggage = d.luggageCount === "" ? null : Number(d.luggageCount);
  if (luggage !== leg.luggageCount) c.luggageCount = luggage;
  const special = d.specialRequirements.trim() || null;
  if (special !== (leg.specialRequirements ?? null)) c.specialRequirements = special;
  return c;
}

/**
 * Shared "Edit Quote" / "Edit Booking" trigger + form — lets a Master Admin
 * or the booking's owner change journey details on any of its legs, the
 * notes to the customer, and/or charge the customer or adjust a supplier's
 * payout, at any stage right up until its job has been completed. Used from
 * both the Quote detail page and the Dispatch job detail page (see
 * amendBookingAction).
 *
 * Every leg can be edited in the same save (the leg buttons switch which
 * one the fields show; edits on the others are kept), so the customer gets
 * one updated quote or booking email for the whole change instead of one
 * per leg.
 */
export function EditBookingButton({
  quoteId,
  quoteStatus,
  jobStatus,
  currency,
  canEdit,
  legs,
  customerNotes = null,
  className = "mt-2 w-full rounded-xl border px-4 py-2.5 text-sm font-bold",
}: {
  quoteId: string;
  quoteStatus: QuoteStatus;
  jobStatus: JobStatus | null;
  currency: string;
  canEdit: boolean;
  legs: EditableLeg[];
  /** The current version's "Notes to customer". */
  customerNotes?: string | null;
  className?: string;
}) {
  const notify = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [selectedLegId, setSelectedLegId] = useState(legs[0]?.id ?? "");
  const [drafts, setDrafts] = useState<Record<string, LegDraft>>({});
  const [notes, setNotes] = useState(customerNotes ?? "");
  const [chargeAmount, setChargeAmount] = useState("");
  const [supplierAmount, setSupplierAmount] = useState("");
  const [supplierNote, setSupplierNote] = useState("");
  const [emailCustomer, setEmailCustomer] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!canEdit || UNEDITABLE_QUOTE_STATUSES.includes(quoteStatus) || jobStatus === "completed") return null;

  const isQuoteStage = QUOTE_STAGE_STATUSES.includes(quoteStatus);
  const isDraft = quoteStatus === "draft";
  const noun = isQuoteStage ? "quote" : "booking";
  const currentLeg = legs.find((l) => l.id === selectedLegId) ?? null;
  const currentDraft = currentLeg ? (drafts[currentLeg.id] ?? draftFromLeg(currentLeg)) : null;

  function isLegEdited(leg: EditableLeg) {
    const d = drafts[leg.id];
    return !!d && Object.keys(legChanges(leg, d)).length > 0;
  }

  function setField(field: keyof LegDraft, value: string) {
    if (!currentLeg || !currentDraft) return;
    setDrafts((prev) => ({ ...prev, [currentLeg.id]: { ...currentDraft, [field]: value } }));
  }

  function openModal() {
    setError(null);
    setReason("");
    setDrafts({});
    setSelectedLegId(legs[0]?.id ?? "");
    setNotes(customerNotes ?? "");
    setChargeAmount("");
    setSupplierAmount("");
    setSupplierNote("");
    setEmailCustomer(true);
    setOpen(true);
  }

  function submit() {
    if (!reason.trim()) {
      setError("A reason is required.");
      return;
    }
    const input: AmendBookingInput = { reason, notifyCustomer: emailCustomer };

    const legEdits: AmendBookingLegEdit[] = [];
    for (const leg of legs) {
      const d = drafts[leg.id];
      if (!d) continue;
      const changes = legChanges(leg, d);
      if (Object.keys(changes).length > 0) legEdits.push({ legId: leg.id, changes });
    }
    if (legEdits.length > 0) input.legEdits = legEdits;

    if ((notes.trim() || null) !== (customerNotes?.trim() || null)) input.customerNotes = notes.trim() || null;

    const chargeNum = chargeAmount.trim() === "" ? 0 : Number(chargeAmount);
    if (chargeNum) input.priceAdjustment = chargeNum;

    const supplierNum = supplierAmount.trim() === "" ? 0 : Number(supplierAmount);
    if (supplierNum) input.supplierAdjustment = { amount: supplierNum, note: supplierNote };

    if (!input.legEdits && input.customerNotes === undefined && !input.priceAdjustment && !input.supplierAdjustment) {
      setError("Change at least one journey detail or the notes, or enter a customer or supplier amount.");
      return;
    }

    setError(null);
    startTransition(async () => {
      const result = await amendBookingAction(quoteId, input);
      if (result?.error) {
        setError(result.error);
        notify(result.error);
        return;
      }
      notify(
        result?.warning
          ? result.warning
          : result?.customerEmailed
            ? isQuoteStage
              ? "Quote updated and re-sent to the customer"
              : "Booking updated and the customer was emailed"
            : isQuoteStage
              ? "Quote updated"
              : "Booking updated",
      );
      setOpen(false);
    });
  }

  const editedLegCount = legs.filter(isLegEdited).length;

  return (
    <>
      <button type="button" onClick={openModal} className={className}>
        {isQuoteStage ? "Edit Quote" : "Edit Booking"}
      </button>

      {open && (
        <ConfirmDetailModal
          open
          onClose={() => !pending && setOpen(false)}
          title={`Edit this ${noun}`}
          description={
            isQuoteStage
              ? "Change the itinerary, notes or price on this same quote. The customer keeps one quote: its link and PDF always show the latest version, and every change is kept in the edit and version history."
              : "Edit journey details and notes, and/or charge the customer or adjust the supplier's payout. Every change is logged with the reason below and, where relevant, emailed to the customer and supplier."
          }
          pending={pending}
          error={error}
          confirmLabel={isQuoteStage && !isDraft && emailCustomer ? "Save & Re-send Quote" : "Save Changes"}
          onConfirm={submit}
        >
          <div className="space-y-4">
            <label className="block text-sm font-bold">
              Reason (required)
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 min-h-16 w-full rounded-xl border px-3 py-2 font-normal"
                placeholder={`Why is this ${noun} being edited? e.g. customer changed the pickup time`}
              />
            </label>

            {legs.length > 1 && (
              <div>
                <div className="text-xs font-black uppercase tracking-wide text-slate-400">
                  Which leg? <span className="font-bold normal-case tracking-normal">— you can edit several before saving</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {legs.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => setSelectedLegId(l.id)}
                      className={`rounded-lg border px-3 py-1.5 text-left text-xs font-bold ${
                        l.id === selectedLegId
                          ? "border-primary-500 bg-primary-50 text-primary-700"
                          : "border-slate-200 text-slate-600"
                      }`}
                    >
                      Leg {l.sequence}: {l.pickupAddress} → {l.destinationAddress}
                      {isLegEdited(l) && (
                        <span className="ml-2 rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] font-black uppercase text-orange-700">
                          Edited
                        </span>
                      )}
                    </button>
                  ))}
                </div>
                {editedLegCount > 0 && (
                  <p className="mt-1 text-xs text-slate-500">
                    {editedLegCount} leg{editedLegCount === 1 ? "" : "s"} changed — all saved together.
                  </p>
                )}
              </div>
            )}

            {currentLeg && currentDraft && (
              <div>
                <div className="text-xs font-black uppercase tracking-wide text-slate-400">
                  Journey details {legs.length > 1 && `— Leg ${currentLeg.sequence}`}
                </div>
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm font-bold">
                    Pickup
                    <input
                      value={currentDraft.pickupAddress}
                      onChange={(e) => setField("pickupAddress", e.target.value)}
                      className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                    />
                  </label>
                  <label className="block text-sm font-bold">
                    Destination
                    <input
                      value={currentDraft.destinationAddress}
                      onChange={(e) => setField("destinationAddress", e.target.value)}
                      className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                    />
                  </label>
                  <label className="block text-sm font-bold">
                    Pickup date
                    <input
                      type="date"
                      value={currentDraft.pickupDate}
                      onChange={(e) => setField("pickupDate", e.target.value)}
                      className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                    />
                  </label>
                  <label className="block text-sm font-bold">
                    Pickup time
                    <input
                      type="time"
                      value={currentDraft.pickupTime}
                      onChange={(e) => setField("pickupTime", e.target.value)}
                      className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                    />
                  </label>
                  <label className="block text-sm font-bold">
                    Passengers
                    <input
                      type="number"
                      min={0}
                      value={currentDraft.passengerCount}
                      onChange={(e) => setField("passengerCount", e.target.value)}
                      className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                    />
                  </label>
                  <label className="block text-sm font-bold">
                    Luggage
                    <input
                      type="number"
                      min={0}
                      value={currentDraft.luggageCount}
                      onChange={(e) => setField("luggageCount", e.target.value)}
                      className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                    />
                  </label>
                  <label className="block text-sm font-bold sm:col-span-2">
                    Special requirements
                    <textarea
                      value={currentDraft.specialRequirements}
                      onChange={(e) => setField("specialRequirements", e.target.value)}
                      className="mt-1 min-h-16 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                      placeholder="e.g. wheelchair access, child seats, extra luggage space"
                    />
                  </label>
                </div>
              </div>
            )}

            <div>
              <div className="text-xs font-black uppercase tracking-wide text-slate-400">Notes to customer</div>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="mt-2 min-h-24 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                placeholder="Shown on the customer's quote page and PDF, e.g. itinerary details, what's included"
              />
              <p className="mt-1 text-xs text-slate-400">
                Changing the notes saves a new version of the quote. Earlier versions stay in the Version history.
              </p>
            </div>

            <div>
              <div className="text-xs font-black uppercase tracking-wide text-slate-400">Customer charge</div>
              <label className="mt-2 block text-sm font-bold">
                Amount ({currency}) — positive charges more, negative credits back
                <input
                  type="number"
                  step="0.01"
                  value={chargeAmount}
                  onChange={(e) => setChargeAmount(e.target.value)}
                  placeholder="0.00"
                  className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                />
              </label>
              <p className="mt-1 text-xs text-slate-400">
                A positive amount adds to the balance due. A negative amount lowers the price — if that leaves the
                customer overpaid, a refund is automatically queued for Finance.
              </p>
            </div>

            {!isQuoteStage && (
              <div>
                <div className="text-xs font-black uppercase tracking-wide text-slate-400">Supplier payout</div>
                <label className="mt-2 block text-sm font-bold">
                  Amount ({currency}) — positive pays them more, negative reduces/refunds
                  <input
                    type="number"
                    step="0.01"
                    value={supplierAmount}
                    onChange={(e) => setSupplierAmount(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                  />
                </label>
                <label className="mt-2 block text-sm font-bold">
                  Note (optional)
                  <input
                    value={supplierNote}
                    onChange={(e) => setSupplierNote(e.target.value)}
                    className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
                    placeholder="e.g. shorter trip, extra waiting time"
                  />
                </label>
              </div>
            )}

            {isDraft ? (
              <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
                This quote is still a draft, so the customer isn&apos;t emailed.
              </p>
            ) : (
              <label className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  checked={emailCustomer}
                  onChange={(e) => setEmailCustomer(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-bold">
                    {isQuoteStage ? "Email the updated quote to the customer" : "Email the customer about this update"}
                  </span>
                  <span className="block text-xs text-slate-500">
                    One email listing what changed, with the same quote link. Untick it to save quietly.
                  </span>
                </span>
              </label>
            )}
          </div>
        </ConfirmDetailModal>
      )}
    </>
  );
}
