"use client";

import { useMemo, useState, useTransition } from "react";
import { ConfirmDetailModal } from "@/components/ui/ConfirmDetailModal";
import { useToast } from "@/components/ui/Toast";
import { markLeadsSpamAction } from "@/app/(staff)/leads/spamActions";

const FREE_MAIL = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton(mail)?|gmx|web|mail|yandex|zoho|qq|163|126|naver|rediffmail|btinternet|sky|virginmedia|orange|free|wanadoo|libero|t-online)\./i;

/** Mirrors lib/leadSpam.ts spamSenderTarget for display — a company domain is blocked whole, a free-mail address only on its own. */
function blockLabel(email: string) {
  const clean = email.trim().toLowerCase();
  return FREE_MAIL.test(clean) ? clean : clean.split("@")[1] ?? clean;
}

export interface SpamCandidate {
  id: string;
  label: string;
  email: string | null;
}

/**
 * Confirm "Mark as spam" for one or many leads. Managers also get "block
 * this sender", which sends future leads from that email/domain straight to
 * Spam and sweeps their existing leads in too (markLeadsSpamAction).
 */
export function MarkSpamModal({
  leads,
  canBlock,
  onClose,
  onDone,
}: {
  leads: SpamCandidate[];
  canBlock: boolean;
  onClose: () => void;
  onDone?: () => void;
}) {
  const notify = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const senders = useMemo(
    () => [...new Set(leads.map((l) => l.email).filter((e): e is string => !!e && e.includes("@")).map(blockLabel))],
    [leads],
  );
  const [block, setBlock] = useState(false);

  function confirm() {
    setError(null);
    startTransition(async () => {
      const result = await markLeadsSpamAction(
        leads.map((l) => l.id),
        { blockSender: canBlock && block && senders.length > 0 },
      );
      if (result.error !== null) {
        setError(result.error);
        return;
      }
      const { marked, blocked, skipped } = result;
      if (marked === 0 && blocked.length === 0 && skipped.length > 0) {
        setError(skipped.join(" "));
        return;
      }
      const parts = [`${marked} lead${marked === 1 ? "" : "s"} moved to Spam`];
      if (blocked.length > 0) parts.push(`blocked ${blocked.join(", ")}`);
      if (skipped.length > 0) parts.push(`not moved: ${skipped.join("; ")}`);
      notify(parts.join(" — "));
      onDone?.();
      onClose();
    });
  }

  const single = leads.length === 1;
  return (
    <ConfirmDetailModal
      open
      onClose={() => !pending && onClose()}
      title={single ? "Mark this lead as spam?" : `Mark ${leads.length} leads as spam?`}
      description="It moves to the Spam folder and out of everyone's lead lists. Any quote already sent from it that hasn't been accepted is cancelled, so no reminders go out. You can restore it from Spam with Not spam."
      details={
        single
          ? [
              { label: "Lead", value: leads[0]!.label },
              { label: "Email", value: leads[0]!.email ?? "—" },
            ]
          : [{ label: "Leads", value: `${leads.length} selected` }]
      }
      destructive
      pending={pending}
      error={error}
      confirmLabel={block && canBlock && senders.length > 0 ? "Mark as spam & block" : "Mark as spam"}
      onConfirm={confirm}
    >
      {canBlock && senders.length > 0 && (
        <label className="flex items-start gap-3 rounded-xl border p-3 text-sm">
          <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} className="mt-0.5 h-4 w-4" />
          <span>
            <span className="block font-bold">
              Block {senders.length === 1 ? senders[0] : `${senders.length} senders (${senders.slice(0, 3).join(", ")}${senders.length > 3 ? "…" : ""})`}
            </span>
            <span className="block text-slate-500">
              Future leads from {senders.length === 1 ? "this sender" : "these senders"} go straight to Spam, and their other existing leads are moved
              there now. Gmail/Outlook-type addresses are blocked one address at a time, never the whole provider.
            </span>
          </span>
        </label>
      )}
    </ConfirmDetailModal>
  );
}
