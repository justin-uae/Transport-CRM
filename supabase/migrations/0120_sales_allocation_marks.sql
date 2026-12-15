-- =============================================================================
-- Sales report: mark a booking as allocated by hand.
--
-- Some bookings are given to a transport company outside the CRM (phone,
-- WhatsApp, a partner's own system), so they never get a job_allocations
-- row and the Sales report (/sales) keeps showing them as Not allocated.
-- Master Admin can now record that it was allocated: the date, the
-- company, and what was paid to them. This is a record only. It does not
-- create an allocation, offer the job to anyone or touch supplier payments.
--
-- The report counts a marked booking as allocated on allocated_on and uses
-- amount as its driver cost for net margin. A real allocation that covers
-- every leg always takes priority over the mark.
--
-- Each mark and removal is also written to the quote's Timeline
-- (quote_events) and to the lead's history (audit_log), from the app.
-- =============================================================================

create table sales_allocation_marks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  -- One mark per booking: saving again edits it.
  job_id uuid not null unique references jobs(id) on delete cascade,
  allocated_on date not null,
  company_name text not null check (length(trim(company_name)) > 0),
  amount numeric(12, 2) not null check (amount >= 0),
  currency text not null default 'EUR',
  contact text,
  vehicle text,
  reference text,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index sales_allocation_marks_tenant_day_idx on sales_allocation_marks(tenant_id, allocated_on);

alter table sales_allocation_marks enable row level security;

-- Master Admin only, like the Sales report itself.
create policy sales_allocation_marks_select on sales_allocation_marks for select
  using (tenant_id = current_tenant_id() and is_master_admin());
create policy sales_allocation_marks_insert on sales_allocation_marks for insert
  with check (tenant_id = current_tenant_id() and is_master_admin());
create policy sales_allocation_marks_update on sales_allocation_marks for update
  using (tenant_id = current_tenant_id() and is_master_admin())
  with check (tenant_id = current_tenant_id() and is_master_admin());
create policy sales_allocation_marks_delete on sales_allocation_marks for delete
  using (tenant_id = current_tenant_id() and is_master_admin());

-- Two new Timeline events. Same list as 0114_special_deals.sql plus these.
alter table quote_events drop constraint if exists quote_events_event_check;
alter table quote_events add constraint quote_events_event_check
  check (event in (
    'sent', 'viewed', 'accepted', 'rejected', 'expired', 'cancelled', 'partially_paid', 'paid', 'reassigned',
    'card_payment_requested', 'card_payment_approved', 'card_payment_rejected',
    'reminder_sent', 'reminders_paused', 'reminders_resumed', 'reminders_opted_out', 'reminders_opt_out_cleared',
    'expiry_changed',
    'price_changed',
    'special_deal',
    'special_deal_auto',
    'allocation_marked',
    'allocation_mark_removed'
  ));
