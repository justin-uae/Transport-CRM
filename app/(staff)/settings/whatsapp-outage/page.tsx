import { notFound } from "next/navigation";
import { PageHead } from "@/components/ui/PageHead";
import { PageGuide } from "@/components/ui/PageGuide";
import { Alert } from "@/components/ui/Alert";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getWhatsAppOutage } from "@/lib/whatsappOutage";
import { WhatsAppOutageForm } from "./WhatsAppOutageForm";

export default async function WhatsAppOutagePage() {
  const profile = await requireProfile();
  if (!profile.is_master_admin) notFound();

  const supabase = await createClient();
  const outage = await getWhatsAppOutage(supabase, profile.tenant_id);

  return (
    <div>
      <PageHead
        eyebrow="Administration"
        title="WhatsApp Outage Notice"
        text="When WhatsApp replies from the CRM aren't reaching customers, tell the team to reply from their own WhatsApp and pause the AI."
        action={
          <PageGuide
            title="WhatsApp Outage Notice"
            subtitle="A banner for the team while WhatsApp sending from the CRM is down."
            sections={[
              {
                heading: "When it's on",
                bullets: true,
                body: [
                  "Everyone who handles WhatsApp sees a red banner at the top of every page saying CRM replies aren't reaching customers and to reply from their own WhatsApp.",
                  "In the WhatsApp inbox, each chat gets an Open in WhatsApp button that opens the customer's number in WhatsApp on their phone or WhatsApp Web.",
                  "Customer messages still arrive in the CRM inbox as normal, so staff can keep using it to see who has written.",
                  "The AI stops replying to WhatsApp messages: no answers, no \"sorry\" message, and no leads or quotes created from chats. Staff create leads by hand for now.",
                  "So no message is missed, sales users get the new-message popup at any hour, even outside the WhatsApp Takeover hours or if Takeover is switched off. A new message on a chat they already own also pops up, with an Open in WhatsApp button.",
                ],
              },
              {
                heading: "What it doesn't do",
                bullets: true,
                body: [
                  "It doesn't fix sending. Messages staff type in the CRM still won't arrive until WhatsApp is working again.",
                  "Turn it off as soon as WhatsApp works again: the banner goes away and the AI starts replying to new messages. Chats that came in meanwhile aren't answered by the AI later, so make sure staff have replied to them.",
                ],
              },
            ]}
          />
        }
      />

      <div className="max-w-3xl space-y-4">
        {!outage.available && (
          <Alert type="warning" title="Needs a database update" text="Apply migration 0122_whatsapp_outage_notice.sql in Supabase, then reload this page." />
        )}
        <WhatsAppOutageForm initial={outage} />
      </div>
    </div>
  );
}
