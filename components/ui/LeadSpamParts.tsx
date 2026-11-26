"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ShieldOff, Undo2 } from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { restoreLeadFromSpamAction, unblockSpamSenderAction } from "@/app/(staff)/leads/spamActions";
import { formatDate } from "@/lib/formatDate";

/** "Not spam" — restores a lead to its owner's list (or the open pool). */
export function NotSpamButton({ leadId, className, onDone }: { leadId: string; className?: string; onDone?: () => void }) {
  const notify = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={(e) => {
        e.stopPropagation();
        startTransition(async () => {
          const result = await restoreLeadFromSpamAction(leadId);
          if (result.error) {
            notify(result.error);
            return;
          }
          notify(result.status === "open_pool" ? "Lead restored to the open pool" : "Lead restored to its owner's list");
          onDone?.();
          router.refresh();
        });
      }}
      className={
        className ??
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-300 px-3 py-2 text-xs font-bold text-emerald-700 disabled:opacity-60"
      }
    >
      <Undo2 size={13} />
      {pending ? "Restoring…" : "Not spam"}
    </button>
  );
}

export interface BlockedSender {
  id: string;
  kind: "email" | "domain";
  value: string;
  blocked_count: number;
  last_blocked_at: string | null;
  created_at: string;
}

/** Spam tab, managers only: every blocked email/domain with how many leads it has caught since. */
export function BlockedSendersPanel({ senders }: { senders: BlockedSender[] }) {
  const notify = useToast();
  const router = useRouter();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  if (senders.length === 0) {
    return (
      <p className="rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-500">
        No blocked senders yet. When you mark a lead as spam, tick <b>Block</b> to send that sender&apos;s future leads straight here.
      </p>
    );
  }

  return (
    <div className="rounded-xl border">
      <div className="border-b px-4 py-2.5 text-xs font-bold uppercase text-slate-400">Blocked senders ({senders.length})</div>
      <ul className="divide-y">
        {senders.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
            <div className="min-w-0">
              <span className="font-bold">{s.value}</span>
              <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">
                {s.kind === "domain" ? "Whole domain" : "Email address"}
              </span>
              <div className="text-xs text-slate-400">
                Blocked {formatDate(s.created_at)} · caught {s.blocked_count} new lead{s.blocked_count === 1 ? "" : "s"} since
              </div>
            </div>
            <button
              type="button"
              disabled={pendingId === s.id}
              onClick={() => {
                if (!window.confirm(`Unblock ${s.value}? Its future leads will come in normally again. Leads already in Spam stay there.`)) return;
                setPendingId(s.id);
                startTransition(async () => {
                  const result = await unblockSpamSenderAction(s.id);
                  setPendingId(null);
                  if (result.error) {
                    notify(result.error);
                    return;
                  }
                  notify(`${s.value} unblocked`);
                  router.refresh();
                });
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-600 disabled:opacity-60"
            >
              <ShieldOff size={13} />
              {pendingId === s.id ? "Unblocking…" : "Unblock"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
