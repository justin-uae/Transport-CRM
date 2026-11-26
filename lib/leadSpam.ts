import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

type Admin = SupabaseClient<Database>;

/**
 * Lead spam folder + blocked senders (0117_lead_spam_senders.sql).
 *
 * Blocking works on the sender's email: a company domain blocks the whole
 * domain (the "Tourist catalogue" bot writes as camille@touristdock.com,
 * amelie@travellego.com, …), but a free-mail domain only ever blocks the one
 * address — blocking gmail.com would silently bin real customers.
 */
const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "yahoo.fr", "yahoo.de", "ymail.com",
  "hotmail.com", "hotmail.co.uk", "hotmail.fr", "hotmail.de", "hotmail.it", "outlook.com", "outlook.fr",
  "live.com", "live.co.uk", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me",
  "protonmail.com", "gmx.com", "gmx.de", "gmx.net", "web.de", "mail.com", "yandex.com", "yandex.ru",
  "mail.ru", "zoho.com", "qq.com", "163.com", "126.com", "naver.com", "rediffmail.com", "btinternet.com",
  "sky.com", "virginmedia.com", "orange.fr", "free.fr", "wanadoo.fr", "libero.it", "t-online.de",
]);

export interface SpamSenderTarget {
  kind: "email" | "domain";
  value: string;
}

/** What "block this sender" blocks for an email — its domain, unless that's a free-mail provider. Null for a missing/invalid email. */
export function spamSenderTarget(email: string | null | undefined): SpamSenderTarget | null {
  const clean = email?.trim().toLowerCase();
  if (!clean || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) return null;
  const domain = clean.split("@")[1]!;
  return FREE_EMAIL_DOMAINS.has(domain) ? { kind: "email", value: clean } : { kind: "domain", value: domain };
}

/**
 * Is this incoming lead's sender blocked? Returns the matching block (and
 * bumps its counter) or null. Fails open — a missing table (0117 not
 * applied) or any error just means "not blocked", never a failed intake.
 */
export async function findBlockedSender(admin: Admin, tenantId: string, email: string | null | undefined) {
  const clean = email?.trim().toLowerCase().replace(/[",()\s]/g, "");
  if (!clean || !clean.includes("@")) return null;
  const domain = clean.split("@")[1]!;
  try {
    const { data, error } = await admin
      .from("lead_spam_senders")
      .select("id, kind, value, blocked_count")
      .eq("tenant_id", tenantId)
      .or(`and(kind.eq.email,value.eq."${clean}"),and(kind.eq.domain,value.eq."${domain}")`)
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    await admin
      .from("lead_spam_senders")
      .update({ blocked_count: data.blocked_count + 1, last_blocked_at: new Date().toISOString() })
      .eq("id", data.id);
    return data;
  } catch {
    return null;
  }
}

/** Fields to spread into a lead insert when the sender is blocked — saved straight into Spam, which skips routing, notifications and auto-quote. */
export function blockedLeadFields(block: { kind: string; value: string } | null) {
  if (!block) return {};
  return {
    status: "spam" as const,
    routing_note: `Sent to Spam automatically — sender ${block.kind === "domain" ? "domain" : "address"} ${block.value} is blocked`,
  };
}
