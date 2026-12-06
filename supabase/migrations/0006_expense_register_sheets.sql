-- ============================================================================
-- 0006 — Expense register in Google Sheets
-- ----------------------------------------------------------------------------
-- One spreadsheet per year in the Finance shared drive (02 – Budgeting &
-- Reporting): a tab per month listing every paid expense and accepted
-- declaration, plus a Projects tab with budget vs spend. The ERP is the source
-- of truth; the sheet is rewritten from it, so edits made in the sheet are
-- overwritten on the next sync.
-- Safe to re-run.
-- ============================================================================

create table if not exists public.expense_registers (
  year            int primary key check (year between 2000 and 2100),
  spreadsheet_id  text not null,
  url             text not null,
  last_synced_at  timestamptz,
  last_error      text,
  created_at      timestamptz not null default now()
);

alter table public.expense_registers enable row level security;

-- Finance roles can see where the register lives; writes go through the
-- service-role client only.
drop policy if exists expense_registers_select on public.expense_registers;
create policy expense_registers_select on public.expense_registers
  for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));
