"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";

/**
 * Switches the WhatsApp outage notice on or off (0122_whatsapp_outage_notice.sql).
 * Master Admin only, the same as every other tenants setting (tenants_update
 * RLS, 0001_foundation.sql). Pass `note` as undefined to keep the current one.
 */
export async function setWhatsAppOutageAction(enabled: boolean, note?: string): Promise<{ error: string | null }> {
  const actor = await requireProfile();
  if (!actor.is_master_admin) return { error: "Only the Master Admin can change this." };

  const trimmed = note === undefined ? undefined : note.trim().slice(0, 300);
  const supabase = await createClient();

  const { data: current, error: readError } = await supabase
    .from("tenants")
    .select("whatsapp_outage_enabled")
    .eq("id", actor.tenant_id)
    .maybeSingle();
  if (readError) {
    return { error: /whatsapp_outage/.test(readError.message) ? "This needs database update 0122 first." : readError.message };
  }
  const wasOn = !!current?.whatsapp_outage_enabled;

  const update: Record<string, unknown> = { whatsapp_outage_enabled: enabled };
  if (trimmed !== undefined) update.whatsapp_outage_note = trimmed || null;
  if (enabled && !wasOn) {
    update.whatsapp_outage_since = new Date().toISOString();
    update.whatsapp_outage_set_by = actor.id;
  }

  const { error } = await supabase.from("tenants").update(update).eq("id", actor.tenant_id);
  if (error) return { error: error.message };

  await recordAudit({
    tenantId: actor.tenant_id,
    actorId: actor.id,
    action: enabled ? (wasOn ? "whatsapp_outage_notice_updated" : "whatsapp_outage_notice_on") : "whatsapp_outage_notice_off",
    entityType: "tenant",
    entityId: actor.tenant_id,
    newValue: { enabled, note: trimmed ?? null },
  });

  // The banner is rendered by the staff layout on every page.
  revalidatePath("/", "layout");
  return { error: null };
}
