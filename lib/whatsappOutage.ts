import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./supabase/database.types";

export interface WhatsAppOutage {
  enabled: boolean;
  note: string | null;
  since: string | null;
  /** False until 0122_whatsapp_outage_notice.sql is applied. */
  available: boolean;
}

/**
 * The Master Admin's WhatsApp outage notice (0122_whatsapp_outage_notice.sql).
 * Read on its own rather than added to another tenants select, so a missing
 * column (migration not applied yet) only hides the notice instead of
 * breaking whatever else that query loads.
 */
export async function getWhatsAppOutage(supabase: SupabaseClient<Database>, tenantId: string): Promise<WhatsAppOutage> {
  const { data, error } = await supabase
    .from("tenants")
    .select("whatsapp_outage_enabled, whatsapp_outage_note, whatsapp_outage_since")
    .eq("id", tenantId)
    .maybeSingle();
  if (error || !data) return { enabled: false, note: null, since: null, available: !error };
  return {
    enabled: !!data.whatsapp_outage_enabled,
    note: data.whatsapp_outage_note?.trim() || null,
    since: data.whatsapp_outage_since,
    available: true,
  };
}

/** Whether the notice is on, for the WhatsApp webhook: while it is, the AI doesn't reply (lib/whatsappInbound.ts). Off if the column doesn't exist yet. */
export async function isWhatsAppOutageOn(supabase: SupabaseClient<Database>, tenantId: string): Promise<boolean> {
  return (await getWhatsAppOutage(supabase, tenantId)).enabled;
}
