-- ============================================================================
-- Phase 2 — Money out (PRD: Finance module, Project expense tracking)
--
-- * tax_settings: VAT 15% monthly, withholding 3% (services > ETB 10,000,
--   goods > ETB 20,000), payment declaration limit ETB 3,000.
-- * payment_requests: goods/service, amount before VAT, VAT, withholding,
--   net payable, receipt status, bank transfer reference.
-- * supplier_receipts: the supplier's documents that support a payment.
-- * payment_declarations: payments made without a receipt (max ETB 3,000).
-- * payment_documents: Google Drive filing status.
-- * projects: budget lead (approves declarations) + project_costs view.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Tax settings (single row)
-- ----------------------------------------------------------------------------
create table if not exists public.tax_settings (
  id                         boolean primary key default true check (id),
  vat_rate                   numeric(6,4)  not null default 0.15,
  vat_filing_frequency       text          not null default 'monthly',
  wht_rate                   numeric(6,4)  not null default 0.03,
  wht_service_threshold      numeric(14,2) not null default 10000,
  wht_goods_threshold        numeric(14,2) not null default 20000,
  declaration_limit          numeric(14,2) not null default 3000,
  updated_by                 uuid references public.profiles(id) on delete set null,
  updated_at                 timestamptz   not null default now()
);
insert into public.tax_settings (id) values (true) on conflict (id) do nothing;

alter table public.tax_settings enable row level security;
drop policy if exists tax_settings_select on public.tax_settings;
create policy tax_settings_select on public.tax_settings
  for select to authenticated using (public.is_active_user());
drop policy if exists tax_settings_update on public.tax_settings;
create policy tax_settings_update on public.tax_settings
  for update to authenticated
  using (public.current_app_role() in ('finance_manager', 'admin'));

-- ----------------------------------------------------------------------------
-- Document kinds: bank transfer screenshots count as proof of payment
-- ----------------------------------------------------------------------------
alter type document_kind add value if not exists 'bank_screenshot';
alter type document_kind add value if not exists 'withholding_receipt';
alter type document_kind add value if not exists 'declaration';

-- ----------------------------------------------------------------------------
-- Payment requests: withholding + receipt tracking
-- ----------------------------------------------------------------------------
alter table public.payment_requests add column if not exists supply_type        text check (supply_type in ('goods', 'service'));
alter table public.payment_requests add column if not exists amount_before_vat  numeric(14,2);
alter table public.payment_requests add column if not exists vat_amount         numeric(14,2) not null default 0;
alter table public.payment_requests add column if not exists wht_amount         numeric(14,2) not null default 0;
alter table public.payment_requests add column if not exists net_payable        numeric(14,2);
alter table public.payment_requests add column if not exists wht_receipt_number text;
alter table public.payment_requests add column if not exists transaction_ref    text;
alter table public.payment_requests add column if not exists receipt_status     text not null default 'pending'
  check (receipt_status in ('pending', 'matched', 'declared', 'declared_rejected'));

create unique index if not exists payment_requests_transaction_ref_uniq
  on public.payment_requests (lower(transaction_ref)) where transaction_ref is not null;

-- Compute withholding and net payable whenever the money fields change.
-- amount = total paid to the supplier including VAT.
create or replace function public.payment_requests_compute_tax()
returns trigger
language plpgsql
as $$
declare
  s public.tax_settings%rowtype;
  base numeric(14,2);
  threshold numeric(14,2);
begin
  select * into s from public.tax_settings where id;
  base := coalesce(new.amount_before_vat, new.amount - coalesce(new.vat_amount, 0));
  new.amount_before_vat := base;
  new.vat_amount := coalesce(new.vat_amount, 0);

  threshold := case new.supply_type
                 when 'service' then s.wht_service_threshold
                 when 'goods'   then s.wht_goods_threshold
                 else null end;

  if threshold is not null and base > threshold then
    new.wht_amount := round(base * s.wht_rate, 2);
  else
    new.wht_amount := 0;
  end if;

  new.net_payable := new.amount - new.wht_amount;
  return new;
end;
$$;

drop trigger if exists trg_payment_requests_compute_tax on public.payment_requests;
create trigger trg_payment_requests_compute_tax
  before insert or update of amount, amount_before_vat, vat_amount, supply_type
  on public.payment_requests
  for each row execute function public.payment_requests_compute_tax();

-- Withholding receipt number is required before a withheld payment is marked paid.
create or replace function public.enforce_wht_receipt_before_paid()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'paid' and old.status is distinct from 'paid'
     and new.wht_amount > 0 and coalesce(trim(new.wht_receipt_number), '') = '' then
    raise exception 'Payment % withholds % ETB: enter the withholding receipt number before marking it paid.',
      new.reference, new.wht_amount using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enforce_wht_receipt_before_paid on public.payment_requests;
create trigger trg_enforce_wht_receipt_before_paid
  before update on public.payment_requests
  for each row execute function public.enforce_wht_receipt_before_paid();

-- The paid gate now also accepts a bank transfer screenshot as proof.
create or replace function public.enforce_receipt_before_paid()
returns trigger
language plpgsql
as $$
declare
  doc_count integer;
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    select count(*) into doc_count
    from public.payment_documents
    where payment_request_id = new.id
      and kind::text in ('receipt', 'invoice', 'bpv', 'bank_advice', 'bank_screenshot');

    if doc_count = 0 then
      raise exception
        'Cannot mark payment % as paid: attach a receipt, invoice, BPV, bank advice or bank transfer screenshot first.',
        new.reference
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- Payment documents: Google Drive filing
-- ----------------------------------------------------------------------------
alter table public.payment_documents add column if not exists drive_file_id text;
alter table public.payment_documents add column if not exists drive_url     text;
alter table public.payment_documents add column if not exists drive_status  text not null default 'pending'
  check (drive_status in ('pending', 'filed', 'failed', 'skipped'));
alter table public.payment_documents add column if not exists drive_error    text;
alter table public.payment_documents add column if not exists drive_attempts integer not null default 0;
alter table public.payment_documents add column if not exists mime_type      text;

create index if not exists payment_documents_drive_pending_idx
  on public.payment_documents (created_at) where drive_status in ('pending', 'failed');

-- ----------------------------------------------------------------------------
-- Projects: lead + budget visibility
-- ----------------------------------------------------------------------------
alter table public.projects add column if not exists lead_id uuid;
do $$ begin
  alter table public.projects
    add constraint projects_lead_id_fkey foreign key (lead_id) references public.profiles(id) on delete set null;
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------------
-- Supplier receipts
-- ----------------------------------------------------------------------------
create table if not exists public.supplier_receipts (
  id                  uuid primary key default gen_random_uuid(),
  payment_request_id  uuid not null references public.payment_requests(id) on delete cascade,
  supplier_name       text not null,
  supplier_tin        text,
  receipt_number      text not null,
  receipt_date        date not null,
  amount_before_vat   numeric(14,2) not null check (amount_before_vat >= 0),
  vat_amount          numeric(14,2) not null default 0 check (vat_amount >= 0),
  total               numeric(14,2) generated always as (amount_before_vat + vat_amount) stored,
  document_id         uuid references public.payment_documents(id) on delete set null,
  created_by          uuid,
  created_at          timestamptz not null default now(),
  constraint supplier_receipts_created_by_fkey foreign key (created_by) references public.profiles(id) on delete set null
);
create index if not exists supplier_receipts_request_idx on public.supplier_receipts(payment_request_id);
create index if not exists supplier_receipts_date_idx on public.supplier_receipts(receipt_date);
-- The same supplier receipt can never be claimed twice.
create unique index if not exists supplier_receipts_unique_number
  on public.supplier_receipts (coalesce(supplier_tin, lower(supplier_name)), receipt_number);

-- ----------------------------------------------------------------------------
-- Payment declarations (no receipt available)
-- ----------------------------------------------------------------------------
create sequence if not exists public.payment_declaration_seq;

create table if not exists public.payment_declarations (
  id                  uuid primary key default gen_random_uuid(),
  reference           text unique,
  payment_request_id  uuid references public.payment_requests(id) on delete set null,
  project_id          uuid references public.projects(id) on delete set null,
  declared_by         uuid not null,
  payment_date        date not null,
  amount              numeric(14,2) not null check (amount > 0),
  payee_name          text not null,
  payee_phone         text,
  place               text,
  reason_category     text not null check (reason_category in
                        ('casual_labour', 'local_transport', 'site_fee', 'loading', 'other')),
  reason              text not null,
  evidence_path       text,
  evidence_name       text,
  status              text not null default 'submitted'
                        check (status in ('submitted', 'lead_approved', 'accepted', 'rejected')),
  possible_split      boolean not null default false,
  lead_approved_by    uuid,
  lead_approved_at    timestamptz,
  accepted_by         uuid,
  accepted_at         timestamptz,
  rejected_reason     text,
  drive_file_id       text,
  drive_url           text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint payment_declarations_declared_by_fkey      foreign key (declared_by)      references public.profiles(id),
  constraint payment_declarations_lead_approved_by_fkey foreign key (lead_approved_by) references public.profiles(id),
  constraint payment_declarations_accepted_by_fkey      foreign key (accepted_by)      references public.profiles(id)
);
create index if not exists payment_declarations_project_idx on public.payment_declarations(project_id);
create index if not exists payment_declarations_request_idx on public.payment_declarations(payment_request_id);

create or replace function public.payment_declarations_before_insert()
returns trigger
language plpgsql
as $$
declare
  lim numeric(14,2);
begin
  select declaration_limit into lim from public.tax_settings where id;
  if new.amount > lim then
    raise exception 'A payment without a receipt is limited to % ETB. Larger payments need a GM-approved memo.', lim
      using errcode = 'check_violation';
  end if;

  if new.reference is null then
    new.reference := 'DC-' || to_char(now(), 'YYYY') || '-' ||
                     lpad(nextval('public.payment_declaration_seq')::text, 6, '0');
  end if;

  -- Flag a likely split: same person, same payee, same day.
  new.possible_split := exists (
    select 1 from public.payment_declarations d
    where d.declared_by = new.declared_by
      and d.payment_date = new.payment_date
      and lower(d.payee_name) = lower(new.payee_name)
      and d.status <> 'rejected'
  );
  return new;
end;
$$;

drop trigger if exists trg_payment_declarations_before_insert on public.payment_declarations;
create trigger trg_payment_declarations_before_insert
  before insert on public.payment_declarations
  for each row execute function public.payment_declarations_before_insert();

drop trigger if exists trg_payment_declarations_touch on public.payment_declarations;
create trigger trg_payment_declarations_touch
  before update on public.payment_declarations
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- Receipt status: matched when receipts cover the amount, declared when
-- accepted declarations do, otherwise pending.
-- ----------------------------------------------------------------------------
create or replace function public.recompute_receipt_status(p_request uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  amt numeric(14,2);
  receipted numeric(14,2);
  declared numeric(14,2);
  rejected int;
  new_status text;
begin
  if p_request is null then return; end if;
  select amount into amt from payment_requests where id = p_request;
  if amt is null then return; end if;

  select coalesce(sum(total), 0) into receipted from supplier_receipts where payment_request_id = p_request;
  select coalesce(sum(amount) filter (where status = 'accepted'), 0),
         count(*) filter (where status = 'rejected')
    into declared, rejected
    from payment_declarations where payment_request_id = p_request;

  new_status := case
    when receipted >= amt - 1 then 'matched'
    when receipted + declared >= amt - 1 and declared > 0 then 'declared'
    when rejected > 0 and receipted + declared < amt - 1 then 'declared_rejected'
    else 'pending' end;

  update payment_requests set receipt_status = new_status
   where id = p_request and receipt_status is distinct from new_status;
end;
$$;

create or replace function public.trg_receipt_status_from_child()
returns trigger
language plpgsql
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.recompute_receipt_status(old.payment_request_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform public.recompute_receipt_status(new.payment_request_id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_supplier_receipts_status on public.supplier_receipts;
create trigger trg_supplier_receipts_status
  after insert or update or delete on public.supplier_receipts
  for each row execute function public.trg_receipt_status_from_child();

drop trigger if exists trg_payment_declarations_status on public.payment_declarations;
create trigger trg_payment_declarations_status
  after insert or update or delete on public.payment_declarations
  for each row execute function public.trg_receipt_status_from_child();

-- ----------------------------------------------------------------------------
-- RLS
-- ----------------------------------------------------------------------------
alter table public.supplier_receipts    enable row level security;
alter table public.payment_declarations enable row level security;

drop policy if exists supplier_receipts_select on public.supplier_receipts;
create policy supplier_receipts_select on public.supplier_receipts
  for select to authenticated
  using (
    exists (
      select 1 from public.payment_requests pr
      where pr.id = payment_request_id
        and (pr.requester_id = auth.uid() or public.current_app_role() in ('finance', 'finance_manager', 'admin'))
    )
  );

-- Declarations: the declarer, the project lead, the declarer's line manager and finance.
drop policy if exists payment_declarations_select on public.payment_declarations;
create policy payment_declarations_select on public.payment_declarations
  for select to authenticated
  using (
    declared_by = auth.uid()
    or public.current_app_role() in ('finance', 'finance_manager', 'admin')
    or exists (select 1 from public.projects p where p.id = project_id and p.lead_id = auth.uid())
    or exists (select 1 from public.profiles pf where pf.id = declared_by and pf.line_manager_id = auth.uid())
  );
-- Writes go through the API with the service role (approval rules live in code).

-- ----------------------------------------------------------------------------
-- Project cost view
-- ----------------------------------------------------------------------------
create or replace view public.project_costs
with (security_invoker = true) as
select
  p.id                                    as project_id,
  p.name                                  as project_name,
  p.status                                as project_status,
  p.budget                                as budget,
  coalesce(sum(pr.amount) filter (where pr.status in ('approved', 'processing')), 0)  as committed,
  coalesce(sum(pr.amount) filter (where pr.status in ('paid', 'posted')), 0)          as paid,
  coalesce(sum(pr.amount) filter (where pr.status in ('paid', 'posted') and pr.receipt_status = 'matched'), 0)  as paid_receipted,
  coalesce(sum(pr.amount) filter (where pr.status in ('paid', 'posted') and pr.receipt_status = 'declared'), 0) as paid_declared,
  count(*) filter (where pr.status in ('paid', 'posted') and pr.receipt_status in ('pending', 'declared_rejected')) as paid_missing_receipt,
  coalesce(sum(pr.vat_amount) filter (where pr.status in ('paid', 'posted')), 0)      as vat_paid,
  coalesce(sum(pr.wht_amount) filter (where pr.status in ('paid', 'posted')), 0)      as wht_withheld
from public.projects p
left join public.payment_requests pr on pr.project_id = p.id
group by p.id, p.name, p.status, p.budget;

grant select on public.project_costs to authenticated;
