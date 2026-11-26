"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireProfile } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { recordAudit } from "@/lib/audit";
import { spamSenderTarget, type SpamSenderTarget } from "@/lib/leadSpam";
import type { Profile } from "@/lib/supabase/database.types";

/**
 * Lead Spam folder (0117). Marking a lead as spam sets leads.status = 'spam'
 * — the lead leaves My Leads / Open Pool / All and shows under the Spam tab
 * instead; routing, staff notifications and AI auto-quote all already skip
 * that status. Any quote already sent from it that the customer hasn't
 * accepted/paid is cancelled (with its enquiry) so reminders, special deals
 * and follow-ups stop going to the spammer. A lead with an accepted or paid
 * quote is a real booking and can't be marked spam.
 *
 * Who: the lead's owner, anyone who could claim it from the open pool, or a
 * manager (enquiries.reassign / Master Admin). Blocking a sender — so future
 * leads from them go straight to Spam — is managers only, since a block
 * affects every future lead from that address or domain.
 */

const LIVE_QUOTE_STATUSES = ["accepted", "partially_paid", "paid", "converted"];
const CANCELLABLE_QUOTE_STATUSES = ["draft", "sent", "viewed"];
const OPEN_ENQUIRY_STATUSES = ["new", "contacted", "quoting", "awaiting_customer"];
const MAX_SWEEP = 1000;

type Actor = Profile;
type Admin = ReturnType<typeof createAdminClient>;

async function spamPermissions(actor: Actor) {
  const [canManage, canClaim] = await Promise.all([
    hasPermission(actor, PERMISSIONS.ENQUIRIES_REASSIGN),
    hasPermission(actor, PERMISSIONS.ENQUIRIES_CLAIM_OPEN_LEADS),
  ]);
  return { canManage: actor.is_master_admin || canManage, canClaim };
}

/** Moves one lead into Spam (already permission-checked). Returns a reason string when it was skipped. */
async function spamOneLead(admin: Admin, actor: Actor, lead: { id: string; status: string }, reason: string): Promise<string | null> {
  if (lead.status === "spam") return null;

  const { data: enquiries } = await admin.from("enquiries").select("id, status, quotes(id, status, quote_number)").eq("lead_id", lead.id);
  const quotes = (enquiries ?? []).flatMap((e) => (e.quotes as unknown as { id: string; status: string; quote_number: string }[]) ?? []);
  const live = quotes.find((q) => LIVE_QUOTE_STATUSES.includes(q.status));
  if (live) return `${live.quote_number} is already ${live.status.replace("_", " ")} — a real booking can't be marked as spam`;

  const { error } = await admin.from("leads").update({ status: "spam" }).eq("id", lead.id);
  if (error) return error.message;

  const cancellable = quotes.filter((q) => CANCELLABLE_QUOTE_STATUSES.includes(q.status));
  if (cancellable.length > 0) {
    await admin.from("quotes").update({ status: "cancelled" }).in("id", cancellable.map((q) => q.id));
    await admin.from("quote_events").insert(
      cancellable.map((q) => ({ quote_id: q.id, event: "cancelled" as const, detail: `Lead marked as spam by ${actor.full_name}` })),
    );
  }
  const openEnquiries = (enquiries ?? []).filter((e) => OPEN_ENQUIRY_STATUSES.includes(e.status));
  if (openEnquiries.length > 0) {
    await admin.from("enquiries").update({ status: "cancelled" }).in("id", openEnquiries.map((e) => e.id));
  }

  await recordAudit({
    client: admin,
    tenantId: actor.tenant_id,
    actorId: actor.id,
    action: "lead_marked_spam",
    entityType: "lead",
    entityId: lead.id,
    previousValue: { status: lead.status },
    newValue: { status: "spam", reason, cancelledQuotes: cancellable.map((q) => q.quote_number) },
  });
  return null;
}

/**
 * Mark one or more leads as spam. With blockSender (managers only), each
 * lead's sender is blocked too, and every other existing lead from the same
 * blocked email/domain is swept into Spam in the same go.
 */
export async function markLeadsSpamAction(leadIds: string[], options: { blockSender?: boolean } = {}) {
  const actor = await requireProfile();
  const ids = [...new Set(leadIds)].filter(Boolean).slice(0, 500);
  if (ids.length === 0) return { error: "Select at least one lead." };

  const { canManage, canClaim } = await spamPermissions(actor);
  if (options.blockSender && !canManage) return { error: "Only a manager can block a sender." };

  // Read through the viewer's own client so RLS still decides which leads they can see at all.
  const supabase = await createClient();
  const { data: leads } = await supabase
    .from("leads")
    .select("id, status, assigned_user_id, customers(email)")
    .in("id", ids);
  if (!leads || leads.length === 0) return { error: "Lead not found." };

  const admin = createAdminClient();
  const skipped: string[] = [];
  let marked = 0;

  for (const lead of leads) {
    const allowed = canManage || lead.assigned_user_id === actor.id || (lead.status === "open_pool" && canClaim);
    if (!allowed) {
      skipped.push("You can only mark your own leads (or open-pool leads) as spam.");
      continue;
    }
    if (lead.status === "spam") continue;
    const reason = await spamOneLead(admin, actor, lead, "Marked by staff");
    if (reason) skipped.push(reason);
    else marked++;
  }

  // Block senders + sweep their other leads.
  const blocked: string[] = [];
  if (options.blockSender) {
    const targets = new Map<string, SpamSenderTarget>();
    for (const lead of leads) {
      const t = spamSenderTarget((lead.customers as unknown as { email: string | null } | null)?.email);
      if (t) targets.set(`${t.kind}:${t.value}`, t);
    }
    for (const t of targets.values()) {
      const { error } = await admin
        .from("lead_spam_senders")
        .upsert({ tenant_id: actor.tenant_id, kind: t.kind, value: t.value, created_by: actor.id }, { onConflict: "tenant_id,kind,value", ignoreDuplicates: true });
      if (error) {
        skipped.push(`Couldn't block ${t.value}: ${error.message}`);
        continue;
      }
      blocked.push(t.value);
      await recordAudit({
        client: admin,
        tenantId: actor.tenant_id,
        actorId: actor.id,
        action: "lead_spam_sender_blocked",
        entityType: "lead_spam_sender",
        newValue: { kind: t.kind, value: t.value },
      });

      // Other leads already in from this sender.
      const customerQuery = admin.from("customers").select("id").eq("tenant_id", actor.tenant_id);
      // Escape LIKE wildcards so "a_b@x.com" only matches itself.
      const literal = t.value.replace(/[%_\\]/g, (c) => "\\" + c);
      const { data: customers } = await (t.kind === "email"
        ? customerQuery.ilike("email", literal)
        : customerQuery.ilike("email", `%@${literal}`)
      ).limit(MAX_SWEEP);
      const customerIds = (customers ?? []).map((c) => c.id);
      if (customerIds.length === 0) continue;
      const { data: others } = await admin
        .from("leads")
        .select("id, status")
        .eq("tenant_id", actor.tenant_id)
        .in("customer_id", customerIds)
        .neq("status", "spam")
        .limit(MAX_SWEEP);
      for (const other of others ?? []) {
        const reason = await spamOneLead(admin, actor, other, `Sender ${t.value} blocked`);
        if (!reason) marked++;
      }
    }
  }

  revalidatePath("/leads");
  return { error: null, marked, skipped: [...new Set(skipped)], blocked };
}

/** "Not spam" — puts a lead back where it was: its owner's list, or the open pool. Quotes cancelled when it was marked stay cancelled. */
export async function restoreLeadFromSpamAction(leadId: string) {
  const actor = await requireProfile();
  const { canManage } = await spamPermissions(actor);

  const supabase = await createClient();
  const { data: lead } = await supabase.from("leads").select("id, status, assigned_user_id").eq("id", leadId).maybeSingle();
  if (!lead) return { error: "Lead not found." };
  if (lead.status !== "spam") return { error: "This lead isn't in Spam." };
  if (!canManage && lead.assigned_user_id !== actor.id) return { error: "Only the lead's owner or a manager can restore it." };

  const status = lead.assigned_user_id ? ("assigned" as const) : ("open_pool" as const);
  const admin = createAdminClient();
  const { error } = await admin.from("leads").update({ status }).eq("id", leadId);
  if (error) return { error: error.message };

  await recordAudit({
    client: admin,
    tenantId: actor.tenant_id,
    actorId: actor.id,
    action: "lead_unmarked_spam",
    entityType: "lead",
    entityId: leadId,
    previousValue: { status: "spam" },
    newValue: { status },
  });

  revalidatePath("/leads");
  revalidatePath(`/leads/${leadId}`);
  return { error: null, status };
}

/** Remove a sender block (managers only). Leads already in Spam stay there. */
export async function unblockSpamSenderAction(senderId: string) {
  const actor = await requireProfile();
  const { canManage } = await spamPermissions(actor);
  if (!canManage) return { error: "Only a manager can unblock a sender." };

  const admin = createAdminClient();
  const { data: sender } = await admin
    .from("lead_spam_senders")
    .select("id, kind, value")
    .eq("id", senderId)
    .eq("tenant_id", actor.tenant_id)
    .maybeSingle();
  if (!sender) return { error: "Blocked sender not found." };

  const { error } = await admin.from("lead_spam_senders").delete().eq("id", senderId);
  if (error) return { error: error.message };

  await recordAudit({
    client: admin,
    tenantId: actor.tenant_id,
    actorId: actor.id,
    action: "lead_spam_sender_unblocked",
    entityType: "lead_spam_sender",
    entityId: senderId,
    previousValue: { kind: sender.kind, value: sender.value },
  });

  revalidatePath("/leads");
  return { error: null };
}
