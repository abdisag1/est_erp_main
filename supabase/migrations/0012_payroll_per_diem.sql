-- ============================================================================
-- 0012 — Payroll and per diem / accommodation
-- ----------------------------------------------------------------------------
-- * employees: who is paid (not every employee needs an ERP login).
-- * payroll_settings: pension rates and the employment income tax brackets
--   (editable: check them against the current proclamation).
-- * payroll_runs + payroll_lines: one run per month, a line per employee with
--   the figures frozen when the run is finalised.
-- * Finalising a run raises three ordinary payment requests (net salaries,
--   income tax, pension), so approval, "paid from", the bank page, the expense
--   register and the reports all work as for any other payment.
-- * payment_requests.details: trip details for per diem / accommodation.
-- Safe to re-run.
-- ============================================================================

-- Accounts used by payroll and travel
insert into public.chart_of_accounts (code, name, class) values
  ('600002001', 'Pension Contributions',  'expense'),
  ('600003001', 'Per Diem',               'expense'),
  ('600004001', 'Travel Accommodation',   'expense')
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
create table if not exists public.payroll_settings (
  id                     boolean primary key default true check (id),
  employee_pension_rate  numeric(6,4) not null default 0.07,
  employer_pension_rate  numeric(6,4) not null default 0.11,
  -- Monthly employment income tax: [{"upto": 2000, "rate": 0, "deduct": 0}, ..., {"upto": null, ...}]
  -- tax = income × rate − deduct for the first band whose "upto" covers the income.
  tax_brackets           jsonb not null default '[
    {"upto": 2000,  "rate": 0,    "deduct": 0},
    {"upto": 4000,  "rate": 0.15, "deduct": 300},
    {"upto": 7000,  "rate": 0.20, "deduct": 500},
    {"upto": 10000, "rate": 0.25, "deduct": 850},
    {"upto": 14000, "rate": 0.30, "deduct": 1350},
    {"upto": null,  "rate": 0.35, "deduct": 2050}
  ]'::jsonb,
  -- Basic salary is prorated as basic × days worked ÷ this.
  days_basis             int not null default 30 check (days_basis between 1 and 31),
  updated_by             uuid references public.profiles(id) on delete set null,
  updated_at             timestamptz not null default now()
);
insert into public.payroll_settings (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Employees
-- ---------------------------------------------------------------------------
create table if not exists public.employees (
  id                     uuid primary key default gen_random_uuid(),
  full_name              text not null,
  profile_id             uuid unique references public.profiles(id) on delete set null,
  position               text,
  tin                    text,
  pension_number         text,
  bank_name              text,
  bank_account           text,
  basic_salary           numeric(14,2) not null default 0 check (basic_salary >= 0),
  -- Monthly allowances: taxable (housing, position...) and tax-free (e.g. transport within the exempt limit)
  taxable_allowance      numeric(14,2) not null default 0 check (taxable_allowance >= 0),
  non_taxable_allowance  numeric(14,2) not null default 0 check (non_taxable_allowance >= 0),
  pension_applies        boolean not null default true,
  start_date             date,
  end_date               date,
  is_active              boolean not null default true,
  notes                  text,
  created_by             uuid references public.profiles(id) on delete set null,
  created_at             timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Payroll runs and lines
-- ---------------------------------------------------------------------------
create table if not exists public.payroll_runs (
  id                     uuid primary key default gen_random_uuid(),
  year                   int not null check (year between 2000 and 2100),
  month                  int not null check (month between 1 and 12),
  status                 text not null default 'draft' check (status in ('draft', 'finalized', 'void')),
  total_gross            numeric(14,2) not null default 0,
  total_tax              numeric(14,2) not null default 0,
  total_pension_employee numeric(14,2) not null default 0,
  total_pension_employer numeric(14,2) not null default 0,
  total_deductions       numeric(14,2) not null default 0,
  total_net              numeric(14,2) not null default 0,
  net_request_id         uuid references public.payment_requests(id) on delete set null,
  tax_request_id         uuid references public.payment_requests(id) on delete set null,
  pension_request_id     uuid references public.payment_requests(id) on delete set null,
  notes                  text,
  created_by             uuid references public.profiles(id) on delete set null,
  created_at             timestamptz not null default now(),
  finalized_by           uuid references public.profiles(id) on delete set null,
  finalized_at           timestamptz,
  void_reason            text
);
create unique index if not exists payroll_runs_month_uniq
  on public.payroll_runs (year, month) where status <> 'void';

create table if not exists public.payroll_lines (
  id                     uuid primary key default gen_random_uuid(),
  run_id                 uuid not null references public.payroll_runs(id) on delete cascade,
  employee_id            uuid not null references public.employees(id),
  -- Snapshot of the employee when the line was made
  full_name              text not null,
  position               text,
  tin                    text,
  pension_number         text,
  bank_name              text,
  bank_account           text,
  pension_applies        boolean not null default true,
  basic_salary           numeric(14,2) not null default 0,
  -- Inputs for the month
  days_worked            numeric(5,2) not null default 30 check (days_worked >= 0 and days_worked <= 31),
  taxable_allowance      numeric(14,2) not null default 0 check (taxable_allowance >= 0),
  non_taxable_allowance  numeric(14,2) not null default 0 check (non_taxable_allowance >= 0),
  overtime               numeric(14,2) not null default 0 check (overtime >= 0),
  other_taxable          numeric(14,2) not null default 0 check (other_taxable >= 0),
  advance_deduction      numeric(14,2) not null default 0 check (advance_deduction >= 0),
  other_deduction        numeric(14,2) not null default 0 check (other_deduction >= 0),
  -- Results (computed by the app, stored so payslips never change)
  basic_earned           numeric(14,2) not null default 0,
  gross                  numeric(14,2) not null default 0,
  taxable_income         numeric(14,2) not null default 0,
  income_tax             numeric(14,2) not null default 0,
  pension_employee       numeric(14,2) not null default 0,
  pension_employer       numeric(14,2) not null default 0,
  net_pay                numeric(14,2) not null default 0,
  unique (run_id, employee_id)
);

-- Lines can only change while the run is a draft.
create or replace function public.payroll_lines_guard() returns trigger
language plpgsql as $$
declare st text;
begin
  select status into st from public.payroll_runs where id = coalesce(new.run_id, old.run_id);
  if st is distinct from 'draft' then
    raise exception 'This payroll is %: its lines can no longer change', coalesce(st, 'missing');
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists payroll_lines_guard on public.payroll_lines;
create trigger payroll_lines_guard before insert or update or delete on public.payroll_lines
  for each row execute function public.payroll_lines_guard();

-- ---------------------------------------------------------------------------
-- Payment requests: trip details and the payroll they came from
-- ---------------------------------------------------------------------------
alter table public.payment_requests add column if not exists details jsonb;
alter table public.payment_requests add column if not exists payroll_run_id uuid references public.payroll_runs(id) on delete set null;

-- ---------------------------------------------------------------------------
-- RLS: read for finance roles; all writes go through the server (service role).
-- ---------------------------------------------------------------------------
alter table public.payroll_settings enable row level security;
alter table public.employees        enable row level security;
alter table public.payroll_runs     enable row level security;
alter table public.payroll_lines    enable row level security;

drop policy if exists payroll_settings_select on public.payroll_settings;
create policy payroll_settings_select on public.payroll_settings for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));
drop policy if exists employees_select on public.employees;
create policy employees_select on public.employees for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));
drop policy if exists payroll_runs_select on public.payroll_runs;
create policy payroll_runs_select on public.payroll_runs for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));
drop policy if exists payroll_lines_select on public.payroll_lines;
create policy payroll_lines_select on public.payroll_lines for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));
