-- ============================================================================
-- 0010 — Phase 3a: customers, sales invoices, collections
-- ----------------------------------------------------------------------------
-- Sales invoices are ISSUED by the fiscal machine or the authorised invoice
-- pad; the ERP RECORDS them (number, customer, amounts, a copy) so the
-- receivable, VAT on sales and collections can be tracked and reconciled.
--
-- A collection is money received from a customer (into a bank account, or
-- cash). It is allocated to one or more invoices. When the customer withholds
-- tax, the invoice is settled by cash received + the withholding certificate:
--   invoice 115,000 = 112,000 received + 3,000 withheld (certificate)
-- Money not allocated yet stays on the collection as an advance.
-- Recording is finance-only (finance, finance manager, GM).
-- Safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Bank accounts (Cooperative Bank of Oromia is the account reconciled)
-- ---------------------------------------------------------------------------
insert into public.chart_of_accounts (code, name, class) values
  ('100002003', 'Bank - Cooperative Bank of Oromia', 'asset')
on conflict (code) do nothing;

create table if not exists public.bank_accounts (
  id              uuid primary key default gen_random_uuid(),
  name            text not null unique,
  bank            text not null,
  account_number  text,
  coa_code        text references public.chart_of_accounts(code),
  currency        text not null default 'ETB',
  is_active       boolean not null default true,
  created_at      timestamptz not null default now()
);

insert into public.bank_accounts (name, bank, coa_code) values
  ('Coopbank – main', 'Cooperative Bank of Oromia', '100002003')
on conflict (name) do nothing;

alter table public.bank_accounts enable row level security;
drop policy if exists bank_accounts_select on public.bank_accounts;
create policy bank_accounts_select on public.bank_accounts
  for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));

-- ---------------------------------------------------------------------------
-- Customers
-- ---------------------------------------------------------------------------
create table if not exists public.customers (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  tin             text,
  phone           text,
  email           text,
  address         text,
  -- The customer is a withholding agent: it deducts 3% when it pays us.
  withholds_tax   boolean not null default false,
  lead_id         uuid references public.leads(id) on delete set null,
  notes           text,
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists customers_name_uniq on public.customers (lower(name));
create unique index if not exists customers_tin_uniq on public.customers (tin) where tin is not null;

-- ---------------------------------------------------------------------------
-- Sales invoices (recorded from the machine / pad)
-- ---------------------------------------------------------------------------
create table if not exists public.sales_invoices (
  id                 uuid primary key default gen_random_uuid(),
  invoice_number     text not null,
  invoice_date       date not null,
  due_date           date,
  customer_id        uuid not null references public.customers(id),
  project_id         uuid references public.projects(id) on delete set null,
  revenue_coa_code   text references public.chart_of_accounts(code),
  supply_type        text check (supply_type in ('goods', 'service')),
  description        text not null,
  amount_before_vat  numeric(14,2) not null check (amount_before_vat > 0),
  vat_amount         numeric(14,2) not null default 0 check (vat_amount >= 0),
  total              numeric(14,2) generated always as (amount_before_vat + vat_amount) stored,
  -- What the customer is expected to withhold (3% over the threshold, if it is a withholding agent).
  wht_expected       numeric(14,2) not null default 0 check (wht_expected >= 0),
  amount_settled     numeric(14,2) not null default 0,   -- sum of allocations (cash + withholding)
  status             text not null default 'open'
                       check (status in ('open', 'partly_paid', 'paid', 'void')),
  void_reason        text,
  created_by         uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
-- The same machine / pad number can't be recorded twice (voided ones excepted).
create unique index if not exists sales_invoices_number_uniq
  on public.sales_invoices (lower(invoice_number)) where status <> 'void';
create index if not exists sales_invoices_customer_idx on public.sales_invoices (customer_id);
create index if not exists sales_invoices_date_idx on public.sales_invoices (invoice_date);

-- ---------------------------------------------------------------------------
-- Collections (money received) and their allocation to invoices
-- ---------------------------------------------------------------------------
create sequence if not exists public.collection_seq;

create table if not exists public.collections (
  id                      uuid primary key default gen_random_uuid(),
  reference               text unique,
  customer_id             uuid not null references public.customers(id),
  received_date           date not null,
  amount                  numeric(14,2) not null check (amount >= 0),    -- cash/bank received
  wht_amount              numeric(14,2) not null default 0 check (wht_amount >= 0),
  wht_certificate_number  text,
  method                  text not null default 'bank_transfer'
                            check (method in ('bank_transfer', 'check', 'cash', 'telebirr', 'other')),
  bank_account_id         uuid references public.bank_accounts(id),
  transaction_ref         text,
  notes                   text,
  status                  text not null default 'active' check (status in ('active', 'void')),
  void_reason             text,
  created_by              uuid references public.profiles(id) on delete set null,
  created_at              timestamptz not null default now(),
  constraint collections_amount_positive check (amount + wht_amount > 0),
  constraint collections_wht_certificate check (wht_amount = 0 or coalesce(trim(wht_certificate_number), '') <> '')
);
create unique index if not exists collections_transaction_ref_uniq
  on public.collections (transaction_ref) where transaction_ref is not null and status = 'active';
create index if not exists collections_customer_idx on public.collections (customer_id);
create index if not exists collections_date_idx on public.collections (received_date);

create table if not exists public.collection_allocations (
  id             uuid primary key default gen_random_uuid(),
  collection_id  uuid not null references public.collections(id) on delete cascade,
  invoice_id     uuid not null references public.sales_invoices(id),
  amount         numeric(14,2) not null check (amount > 0),
  created_at     timestamptz not null default now(),
  unique (collection_id, invoice_id)
);
create index if not exists collection_allocations_invoice_idx on public.collection_allocations (invoice_id);

create or replace function public.collections_before_insert()
returns trigger language plpgsql as $$
begin
  if new.reference is null then
    new.reference := 'CL-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.collection_seq')::text, 6, '0');
  end if;
  return new;
end;
$$;
drop trigger if exists trg_collections_before_insert on public.collections;
create trigger trg_collections_before_insert
  before insert on public.collections
  for each row execute function public.collections_before_insert();

-- Recompute an invoice's settled amount and status from its active allocations.
create or replace function public.refresh_invoice_settlement(p_invoice uuid)
returns void language plpgsql as $$
declare
  settled numeric(14,2);
begin
  select coalesce(sum(a.amount), 0) into settled
  from public.collection_allocations a
  join public.collections c on c.id = a.collection_id and c.status = 'active'
  where a.invoice_id = p_invoice;

  update public.sales_invoices i
     set amount_settled = settled,
         status = case
           when i.status = 'void' then 'void'
           when settled >= i.total - 0.01 then 'paid'
           when settled > 0 then 'partly_paid'
           else 'open' end,
         updated_at = now()
   where i.id = p_invoice;
end;
$$;

-- Guard allocations: same customer, invoice not void, no over-allocation of
-- either the invoice or the collection.
create or replace function public.collection_allocations_guard()
returns trigger language plpgsql as $$
declare
  inv record;
  col record;
  inv_used numeric(14,2);
  col_used numeric(14,2);
begin
  select * into inv from public.sales_invoices where id = new.invoice_id for update;
  select * into col from public.collections where id = new.collection_id for update;
  if inv.status = 'void' then
    raise exception 'Invoice % is void.', inv.invoice_number using errcode = 'check_violation';
  end if;
  if col.status <> 'active' then
    raise exception 'Collection % is void.', col.reference using errcode = 'check_violation';
  end if;
  if inv.customer_id <> col.customer_id then
    raise exception 'Invoice % belongs to another customer.', inv.invoice_number using errcode = 'check_violation';
  end if;

  select coalesce(sum(a.amount), 0) into inv_used
  from public.collection_allocations a
  join public.collections c on c.id = a.collection_id and c.status = 'active'
  where a.invoice_id = new.invoice_id and a.id <> new.id;
  if inv_used + new.amount > inv.total + 0.01 then
    raise exception 'Invoice % has only % left to settle.', inv.invoice_number, inv.total - inv_used
      using errcode = 'check_violation';
  end if;

  select coalesce(sum(amount), 0) into col_used
  from public.collection_allocations where collection_id = new.collection_id and id <> new.id;
  if col_used + new.amount > col.amount + col.wht_amount + 0.01 then
    raise exception 'Collection % has only % left to allocate.', col.reference, col.amount + col.wht_amount - col_used
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_collection_allocations_guard on public.collection_allocations;
create trigger trg_collection_allocations_guard
  before insert or update on public.collection_allocations
  for each row execute function public.collection_allocations_guard();

create or replace function public.collection_allocations_after()
returns trigger language plpgsql as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then perform public.refresh_invoice_settlement(old.invoice_id); end if;
  if tg_op in ('INSERT', 'UPDATE') then perform public.refresh_invoice_settlement(new.invoice_id); end if;
  return null;
end;
$$;
drop trigger if exists trg_collection_allocations_after on public.collection_allocations;
create trigger trg_collection_allocations_after
  after insert or update or delete on public.collection_allocations
  for each row execute function public.collection_allocations_after();

-- Voiding a collection releases its allocations.
create or replace function public.collections_after_status()
returns trigger language plpgsql as $$
declare
  a record;
begin
  if new.status is distinct from old.status then
    for a in select invoice_id from public.collection_allocations where collection_id = new.id loop
      perform public.refresh_invoice_settlement(a.invoice_id);
    end loop;
  end if;
  return null;
end;
$$;
drop trigger if exists trg_collections_after_status on public.collections;
create trigger trg_collections_after_status
  after update of status on public.collections
  for each row execute function public.collections_after_status();

-- An invoice with money against it can't be voided, and its amounts can't
-- drop below what was already settled.
create or replace function public.sales_invoices_guard()
returns trigger language plpgsql as $$
begin
  if new.status = 'void' and old.status <> 'void' and old.amount_settled > 0 then
    raise exception 'Invoice % has collections against it; void those first.', old.invoice_number
      using errcode = 'check_violation';
  end if;
  if new.amount_before_vat + new.vat_amount < new.amount_settled - 0.01 then
    raise exception 'Invoice % total cannot be below the % already settled.', new.invoice_number, new.amount_settled
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_sales_invoices_guard on public.sales_invoices;
create trigger trg_sales_invoices_guard
  before update on public.sales_invoices
  for each row execute function public.sales_invoices_guard();

-- ---------------------------------------------------------------------------
-- Copies: invoice copies, customer payment proof, withholding certificates.
-- Stored in the private payment-documents bucket, filed to Drive (AR folder).
-- ---------------------------------------------------------------------------
create table if not exists public.sales_documents (
  id              uuid primary key default gen_random_uuid(),
  invoice_id      uuid references public.sales_invoices(id) on delete cascade,
  collection_id   uuid references public.collections(id) on delete cascade,
  kind            text not null check (kind in ('sales_invoice', 'customer_payment', 'wht_certificate', 'other')),
  url             text not null,
  file_name       text not null,
  mime_type       text,
  uploaded_by     uuid references public.profiles(id) on delete set null,
  drive_status    text not null default 'pending' check (drive_status in ('pending', 'filed', 'failed')),
  drive_file_id   text,
  drive_url       text,
  drive_error     text,
  drive_attempts  int not null default 0,
  created_at      timestamptz not null default now(),
  constraint sales_documents_parent check (invoice_id is not null or collection_id is not null)
);
create index if not exists sales_documents_invoice_idx on public.sales_documents (invoice_id);
create index if not exists sales_documents_collection_idx on public.sales_documents (collection_id);

-- ---------------------------------------------------------------------------
-- RLS: finance roles read; writes go through the service-role client.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['customers', 'sales_invoices', 'collections', 'collection_allocations', 'sales_documents'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.current_app_role() in (''finance'', ''finance_manager'', ''admin''))',
      t || '_select', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Record a collection and its allocations in one transaction.
-- p_allocations: [{"invoice_id": "...", "amount": 1000.00}, ...]
-- Called by the server (service role) only.
-- ---------------------------------------------------------------------------
create or replace function public.record_collection(
  p_customer uuid, p_received date, p_amount numeric, p_wht numeric, p_wht_certificate text,
  p_method text, p_bank_account uuid, p_transaction_ref text, p_notes text, p_by uuid,
  p_allocations jsonb
) returns uuid language plpgsql as $$
declare
  cid uuid;
  a jsonb;
begin
  insert into public.collections (customer_id, received_date, amount, wht_amount, wht_certificate_number,
    method, bank_account_id, transaction_ref, notes, created_by)
  values (p_customer, p_received, p_amount, coalesce(p_wht, 0), nullif(trim(p_wht_certificate), ''),
    p_method, p_bank_account, nullif(trim(p_transaction_ref), ''), nullif(trim(p_notes), ''), p_by)
  returning id into cid;

  for a in select * from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb)) loop
    insert into public.collection_allocations (collection_id, invoice_id, amount)
    values (cid, (a->>'invoice_id')::uuid, (a->>'amount')::numeric);
  end loop;
  return cid;
end;
$$;
revoke all on function public.record_collection(uuid, date, numeric, numeric, text, text, uuid, text, text, uuid, jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.record_collection(uuid, date, numeric, numeric, text, text, uuid, text, text, uuid, jsonb) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.record_collection(uuid, date, numeric, numeric, text, text, uuid, text, text, uuid, jsonb) to service_role';
  end if;
end $$;
