-- Spam folder for leads.
--
-- leads.status already has 'spam' (0002) but nothing set it — junk form
-- submissions (e.g. the "Tourist catalogue" bot: "1 Main Street" pickup,
-- fake +xx 1000000000 phones, rotating domains like touristdock.com /
-- travellego.com) sat in reps' My Leads, got routed, and even AI-quoted.
-- Staff now mark leads as spam from the leads list / lead page (no schema
-- needed for that), and a manager can also block the sender so future
-- submissions from that email address or domain are saved straight into
-- the Spam folder — no routing, no notification, no auto-quote (all of
-- which already skip status 'spam').
--
-- Writes go through server actions with the admin client after a
-- permission check, so only a tenant-scoped select policy is needed here.

create table if not exists lead_spam_senders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null check (kind in ('email', 'domain')),
  -- always stored lower-case: "camille@touristdock.com" or "touristdock.com"
  value text not null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  blocked_count int not null default 0,
  last_blocked_at timestamptz,
  unique (tenant_id, kind, value)
);

create index if not exists lead_spam_senders_tenant_idx on lead_spam_senders(tenant_id);

alter table lead_spam_senders enable row level security;

drop policy if exists lead_spam_senders_select on lead_spam_senders;
create policy lead_spam_senders_select on lead_spam_senders for select
  using (tenant_id = current_tenant_id());

create index if not exists leads_status_spam_idx on leads(tenant_id, created_at desc) where status = 'spam';
