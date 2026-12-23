-- WhatsApp outage notice (Settings -> WhatsApp Outage Notice, Master Admin).
-- While it's on, everyone who handles WhatsApp sees a banner on every page
-- saying replies sent from the CRM aren't reaching customers and to reply
-- from their own WhatsApp instead, and the WhatsApp inbox shows an
-- "Open in WhatsApp" button on each chat. It's only a notice: nothing about
-- sending or receiving changes. Customer messages still arrive in the CRM.

alter table tenants
  add column if not exists whatsapp_outage_enabled boolean not null default false,
  -- Optional extra line from the Master Admin, shown under the standard text.
  add column if not exists whatsapp_outage_note text,
  -- When it was last switched on (shown as "since ..."), and by whom.
  add column if not exists whatsapp_outage_since timestamptz,
  add column if not exists whatsapp_outage_set_by uuid references profiles(id) on delete set null;

-- While the notice is on the AI doesn't reply (lib/whatsappInbound.ts), so
-- every new message on an unowned chat must reach a person: the takeover
-- window counts as open at any hour, even if WhatsApp Takeover is switched
-- off. This one function drives the popups (via the whatsapp_conversations
-- RLS policy, 0113) and the Take over action, so both follow. Otherwise
-- unchanged from 0113_whatsapp_sales_takeover.sql.
create or replace function whatsapp_takeover_open(p_tenant_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce((
    select t.whatsapp_outage_enabled
      or (
        t.whatsapp_takeover_enabled
        and extract(isodow from (now() at time zone t.whatsapp_takeover_timezone))::smallint = any(t.whatsapp_takeover_days)
        and case
          when t.whatsapp_takeover_start <= t.whatsapp_takeover_end then
            (now() at time zone t.whatsapp_takeover_timezone)::time >= t.whatsapp_takeover_start
            and (now() at time zone t.whatsapp_takeover_timezone)::time < t.whatsapp_takeover_end
          -- Overnight window, e.g. 20:00 -> 06:00.
          else
            (now() at time zone t.whatsapp_takeover_timezone)::time >= t.whatsapp_takeover_start
            or (now() at time zone t.whatsapp_takeover_timezone)::time < t.whatsapp_takeover_end
        end
      )
    from tenants t where t.id = p_tenant_id
  ), false);
$$;
