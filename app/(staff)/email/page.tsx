import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { EmailCentrePage } from "@/components/pages/EmailCentrePage";
import { buildEmailConversations, type EmailConversation } from "@/lib/emailConversations";
import type { EmailAccount, EmailMessage } from "@/lib/supabase/database.types";

/** Messages loaded per batch; "Load older emails" in the inbox asks for the next batch via ?limit=. */
const MESSAGE_BATCH = 300;
const MAX_MESSAGES = 6000;

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ compose?: string; to?: string; subject?: string; limit?: string }>;
}) {
  const params = await searchParams;
  const requested = Number(params.limit);
  const messageLimit = Number.isFinite(requested) && requested > MESSAGE_BATCH
    ? Math.min(Math.ceil(requested / MESSAGE_BATCH) * MESSAGE_BATCH, MAX_MESSAGES)
    : MESSAGE_BATCH;
  const profile = await requireProfile();
  const canManageTemplates = await hasPermission(profile, PERMISSIONS.ADMIN_MANAGE_TEMPLATES);
  const supabase = await createClient();

  const [{ data: templates }, { data: account }] = await Promise.all([
    canManageTemplates
      ? supabase.from("email_templates").select("*").order("key")
      : Promise.resolve({ data: [] as never[] }),
    supabase.from("email_accounts").select("*").eq("user_id", profile.id).maybeSingle(),
  ]);

  let messages: EmailMessage[] = [];
  let conversations: EmailConversation[] = [];
  let totalMessages = 0;
  if (account) {
    // Read with the service-role client, scoped to the account fetched above
    // (which is only ever the signed-in user's own, by user_id). Through RLS,
    // email_messages_select runs has_permission() once per row, and for
    // non-master-admins that's a multi-table join — on a mailbox of several
    // hundred messages the query hit the statement timeout and the inbox
    // came back empty.
    const admin = createAdminClient();
    const [{ data, error }, { count }] = await Promise.all([
      admin
        .from("email_messages")
        // Everything but the bodies: the list only needs the stored snippet,
        // and the reader fetches bodies when a conversation is opened
        // (loadEmailBodiesAction). Keeps "Load older emails" light even on
        // a mailbox of several thousand messages.
        .select(
          "id, tenant_id, email_account_id, direction, folder, message_uid, message_id, in_reply_to, thread_key, from_name, from_address, to_addresses, cc_addresses, subject, snippet, has_attachments, attachment_meta, is_read, occurred_at, created_at, customer_id, supplier_id, quote_id, is_starred, archived_at",
        )
        .eq("email_account_id", account.id)
        .order("occurred_at", { ascending: false })
        .limit(messageLimit),
      admin.from("email_messages").select("id", { count: "exact", head: true }).eq("email_account_id", account.id),
    ]);
    if (error) console.error("Email Centre: loading messages failed", error.message);
    totalMessages = count ?? (data ?? []).length;
    messages = ((data ?? []) as Omit<EmailMessage, "body_html" | "body_text">[]).map((m) => ({
      ...m,
      // Defaults for before 0112_email_star_archive.sql is applied.
      is_starred: m.is_starred ?? false,
      archived_at: m.archived_at ?? null,
      body_html: null,
      body_text: null,
    }));
    conversations = await buildEmailConversations(supabase, messages, account.email_address);
  }

  return (
    <EmailCentrePage
      templates={templates ?? []}
      canManageTemplates={canManageTemplates}
      account={(account as EmailAccount) ?? null}
      messages={messages}
      conversations={conversations}
      messageLimit={messageLimit}
      hasOlderMessages={totalMessages > messages.length}
      initialCompose={params.compose ? { to: params.to ?? "", subject: params.subject ?? "" } : null}
      signatureProfile={{
        id: profile.id,
        tenant_id: profile.tenant_id,
        full_name: profile.full_name,
        email: profile.email,
        job_title: profile.job_title,
        phone: profile.phone,
        whatsapp_number: profile.whatsapp_number,
        signature_switchboard: profile.signature_switchboard,
        signature_emergency_email: profile.signature_emergency_email,
        signature_website: profile.signature_website,
        signature_logo_url: profile.signature_logo_url,
      }}
    />
  );
}
