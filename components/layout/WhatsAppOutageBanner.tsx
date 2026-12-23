"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { WHATSAPP_OUTAGE_TEXT, WHATSAPP_OUTAGE_TITLE } from "@/lib/whatsappOutageText";
import { setWhatsAppOutageAction } from "@/app/(staff)/settings/whatsapp-outage/actions";

/**
 * Shown on every page while the Master Admin has the WhatsApp outage notice
 * on (Settings -> WhatsApp Outage Notice), to everyone who handles WhatsApp.
 * Not dismissible: it stays until the notice is turned off.
 */
export function WhatsAppOutageBanner({ note, canManage }: { note: string | null; canManage: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <div role="alert" className="bg-red-600 px-4 py-2.5 text-white print:hidden md:px-6 xl:px-8">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-2.5 text-sm">
          <TriangleAlert size={18} className="mt-0.5 shrink-0" />
          <div>
            <b>{WHATSAPP_OUTAGE_TITLE}</b> <span className="text-white/90">{WHATSAPP_OUTAGE_TEXT}</span>
            {note && <div className="mt-0.5 font-bold">{note}</div>}
          </div>
        </div>
        {canManage && (
          <div className="flex shrink-0 items-center gap-3 pl-7 sm:pl-0">
            <Link href="/settings/whatsapp-outage" className="text-xs font-bold text-white/90 underline hover:text-white">
              Edit
            </Link>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  await setWhatsAppOutageAction(false);
                  router.refresh();
                })
              }
              className="rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-60"
            >
              {pending ? "Turning off…" : "Turn off"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
