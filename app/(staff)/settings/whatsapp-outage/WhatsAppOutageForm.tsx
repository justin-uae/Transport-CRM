"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { TriangleAlert } from "lucide-react";
import { Panel } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";
import { formatDateTime } from "@/lib/formatDate";
import { WHATSAPP_OUTAGE_TEXT, WHATSAPP_OUTAGE_TITLE } from "@/lib/whatsappOutageText";
import { setWhatsAppOutageAction } from "./actions";

export function WhatsAppOutageForm({ initial }: { initial: { enabled: boolean; note: string | null; since: string | null; available: boolean } }) {
  const router = useRouter();
  const notify = useToast();
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState(initial.note ?? "");
  const [error, setError] = useState<string | null>(null);

  function save(enabled: boolean) {
    setError(null);
    startTransition(async () => {
      const result = await setWhatsAppOutageAction(enabled, note);
      if (result.error) return setError(result.error);
      notify(enabled ? (initial.enabled ? "Notice updated" : "Outage notice is on for the team") : "Outage notice is off");
      router.refresh();
    });
  }

  return (
    <Panel>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className={clsx("h-2.5 w-2.5 rounded-full", initial.enabled ? "bg-red-500" : "bg-slate-300")} />
            <span className="font-black text-slate-900">{initial.enabled ? "Notice is ON" : "Notice is off"}</span>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {initial.enabled
              ? `The team sees the banner below and the AI is paused on WhatsApp${initial.since ? ` (since ${formatDateTime(initial.since)})` : ""}.`
              : "Turn it on when WhatsApp messages from the CRM aren't being delivered. It also pauses the AI's WhatsApp replies."}
          </p>
        </div>
        <button
          type="button"
          disabled={pending || !initial.available}
          onClick={() => save(!initial.enabled)}
          className={clsx(
            "shrink-0 rounded-xl px-4 py-2.5 text-sm font-bold disabled:opacity-50",
            initial.enabled ? "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50" : "bg-red-600 text-white hover:bg-red-700",
          )}
        >
          {initial.enabled ? "Turn off" : "Turn on notice"}
        </button>
      </div>

      <label className="mt-5 block text-sm">
        <span className="mb-1 block text-xs font-bold text-slate-500">Extra note (optional)</span>
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={300}
          placeholder="e.g. Expected back by Friday. Ask Justin if you need the WhatsApp number on your phone."
          className="w-full rounded-xl border bg-white px-3 py-2.5 text-sm"
        />
      </label>
      {initial.enabled && (
        <button
          type="button"
          disabled={pending || (note.trim() === (initial.note ?? ""))}
          onClick={() => save(true)}
          className="mt-2 text-sm font-bold text-primary-600 hover:underline disabled:text-slate-400 disabled:no-underline"
        >
          Save note
        </button>
      )}

      {error && <p className="mt-3 text-sm font-bold text-red-600">{error}</p>}

      <div className="mt-5">
        <div className="mb-1 text-xs font-bold text-slate-500">What the team sees</div>
        <div className="flex gap-3 rounded-xl bg-red-600 px-4 py-3 text-white">
          <TriangleAlert size={18} className="mt-0.5 shrink-0" />
          <div className="text-sm">
            <b>{WHATSAPP_OUTAGE_TITLE}</b> {WHATSAPP_OUTAGE_TEXT}
            {note.trim() && <div className="mt-1 font-bold">{note.trim()}</div>}
          </div>
        </div>
      </div>
    </Panel>
  );
}
