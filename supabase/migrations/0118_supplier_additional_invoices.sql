-- =============================================================================
-- Supplier additional-service invoices.
--
-- A job's main supplier invoice (job_supplier_invoices) is one per
-- allocation and its amount is locked to agreed_cost. When the supplier
-- does extra work on the day (extra hours, extra stop, waiting time...)
-- the customer gets charged more and the supplier gets paid more, but the
-- supplier had no way to send the matching invoice.
--
-- This adds any number of extra invoices per allocation. The supplier
-- enters the amount, a description of the extra service and the file.
-- Staff (Dispatch or Finance) approve or reject it. Approving writes a
-- positive job_allocation_adjustments row, the same ledger Supplier
-- Payments already adds on top of the main invoice to get the real
-- balance, so no payment maths has to change.
--
-- Also: recalc_allocation_payment_status() only compared payments against
-- the main invoice, ignoring adjustments and refunds, so a job could read
-- "paid" while an extra amount was still owed (or the reverse). It now
-- uses invoice + adjustments vs payments - refunds, and re-runs whenever
-- any of those three ledgers change.
-- =============================================================================

create type supplier_additional_invoice_status as enum ('submitted', 'approved', 'rejected');

create table job_supplier_additional_invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  job_allocation_id uuid not null references job_allocations(id) on delete cascade,
  supplier_id uuid not null references suppliers(id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  currency text not null default 'EUR',
  description text not null,
  notes text,
  storage_path text not null,
  file_name text not null,
  status supplier_additional_invoice_status not null default 'submitted',
  reviewed_by uuid references profiles(id) on delete set null,
  reviewed_at timestamptz,
  rejection_reason text,
  adjustment_id uuid references job_allocation_adjustments(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index job_supplier_additional_invoices_allocation_idx on job_supplier_additional_invoices(job_allocation_id);
create index job_supplier_additional_invoices_status_idx on job_supplier_additional_invoices(tenant_id, status);

alter table job_supplier_additional_invoices enable row level security;

-- Supplier sees their own (by this row's own supplier_id, so it survives a
-- later unassignment, same reasoning as 0073); staff see what they can
-- already see the main invoice for.
create policy job_supplier_additional_invoices_select on job_supplier_additional_invoices for select
  using (
    supplier_id = auth.uid()
    or (
      tenant_id = current_tenant_id()
      and (is_master_admin() or has_permission('bookings.view') or has_permission('finance.view_invoices'))
    )
  );

-- Supplier can submit only on an allocation that is theirs and confirmed
-- or completed. Paid jobs are allowed on purpose: the extra work is often
-- only invoiced after the driver was already paid.
create policy job_supplier_additional_invoices_insert on job_supplier_additional_invoices for insert
  with check (
    supplier_id = auth.uid()
    and status = 'submitted'
    and exists (
      select 1 from job_allocations ja
      where ja.id = job_allocation_id and ja.assigned_supplier_id = auth.uid() and ja.status in ('confirmed', 'completed')
    )
  );

-- Supplier may withdraw their own while still awaiting review. Review
-- (approve/reject) is done server-side with the admin client after an
-- explicit permission check, since approving also writes the adjustment.
create policy job_supplier_additional_invoices_delete on job_supplier_additional_invoices for delete
  using (supplier_id = auth.uid() and status = 'submitted');

-- ---------------------------------------------------------------------------
-- Payment status: invoice + adjustments vs payments - refunds.
-- ---------------------------------------------------------------------------

create or replace function recalc_allocation_payment_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_allocation_id uuid;
  v_invoice_amount numeric(12, 2);
  v_adjustments numeric(12, 2);
  v_paid numeric(12, 2);
  v_refunded numeric(12, 2);
  v_owed numeric(12, 2);
  v_net_paid numeric(12, 2);
begin
  if tg_op = 'DELETE' then
    v_allocation_id := old.job_allocation_id;
  else
    v_allocation_id := new.job_allocation_id;
  end if;

  select amount into v_invoice_amount from job_supplier_invoices where job_allocation_id = v_allocation_id;
  select coalesce(sum(amount), 0) into v_adjustments from job_allocation_adjustments where job_allocation_id = v_allocation_id;
  select coalesce(sum(amount), 0) into v_paid from supplier_payments where job_allocation_id = v_allocation_id;
  select coalesce(sum(amount), 0) into v_refunded from supplier_refunds where job_allocation_id = v_allocation_id;

  v_owed := coalesce(v_invoice_amount, 0) + v_adjustments;
  v_net_paid := v_paid - v_refunded;

  update job_allocations
  set supplier_payment_status = case
    when v_invoice_amount is null then 'unpaid'
    when v_net_paid >= v_owed - 0.01 and v_paid > 0 then 'paid'
    when v_net_paid > 0 then 'partially_paid'
    else 'unpaid'
  end
  where id = v_allocation_id;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists job_allocation_adjustments_recalc_allocation on job_allocation_adjustments;
create trigger job_allocation_adjustments_recalc_allocation
  after insert or update or delete on job_allocation_adjustments
  for each row execute function recalc_allocation_payment_status();

drop trigger if exists supplier_refunds_recalc_allocation on supplier_refunds;
create trigger supplier_refunds_recalc_allocation
  after insert or update or delete on supplier_refunds
  for each row execute function recalc_allocation_payment_status();
