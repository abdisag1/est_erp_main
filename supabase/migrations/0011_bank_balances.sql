-- ============================================================================
-- 0011 — Bank & cash balances per account per month
-- ----------------------------------------------------------------------------
-- Each payment records the account it was paid from; collections already
-- record the account they went into (0010). Every month, finance types the
-- statement's ending balance per account; the ERP compares it with
--   opening + collections in − payments out
-- and shows the difference (money that moved without being recorded: bank
-- charges, unrecorded expenses, transfers...).
-- Safe to re-run.
-- ============================================================================

alter table public.bank_accounts add column if not exists kind text not null default 'bank';
do $$ begin
  alter table public.bank_accounts add constraint bank_accounts_kind_check check (kind in ('bank', 'cash'));
exception when duplicate_object then null; end $$;
-- Balance at the START of opening_date (from the statement), where tracking begins.
alter table public.bank_accounts add column if not exists opening_balance numeric(14,2) not null default 0;
alter table public.bank_accounts add column if not exists opening_date date;

alter table public.payment_requests add column if not exists bank_account_id uuid references public.bank_accounts(id);
create index if not exists payment_requests_bank_paid_idx on public.payment_requests (bank_account_id, paid_at);
create index if not exists collections_bank_date_idx on public.collections (bank_account_id, received_date);

-- Paid bank transfers / cheques recorded before this migration: assign them
-- to the bank account when there is exactly one (Coopbank today).
do $$
declare only_bank uuid;
begin
  if (select count(*) from public.bank_accounts where is_active and kind = 'bank') = 1 then
    select id into only_bank from public.bank_accounts where is_active and kind = 'bank';
    update public.payment_requests
       set bank_account_id = only_bank
     where bank_account_id is null
       and status in ('paid', 'posted')
       and (payment_method in ('bank_transfer', 'check') or (payment_method is null and transaction_ref is not null));
  end if;
end $$;

-- The statement's ending balance, typed by finance each month.
create table if not exists public.bank_month_closings (
  bank_account_id    uuid not null references public.bank_accounts(id) on delete cascade,
  year               int  not null check (year between 2000 and 2100),
  month              int  not null check (month between 1 and 12),
  statement_balance  numeric(14,2) not null,
  -- Optional statement totals for the month, to compare money out / in directly.
  statement_out      numeric(14,2) check (statement_out >= 0),
  statement_in       numeric(14,2) check (statement_in >= 0),
  note               text,
  recorded_by        uuid references public.profiles(id) on delete set null,
  recorded_at        timestamptz not null default now(),
  primary key (bank_account_id, year, month)
);
alter table public.bank_month_closings add column if not exists statement_out numeric(14,2);
alter table public.bank_month_closings add column if not exists statement_in numeric(14,2);

alter table public.bank_month_closings enable row level security;
drop policy if exists bank_month_closings_select on public.bank_month_closings;
create policy bank_month_closings_select on public.bank_month_closings
  for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));
