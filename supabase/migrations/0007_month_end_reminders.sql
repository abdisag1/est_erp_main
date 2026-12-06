-- ============================================================================
-- 0007 — Month-end reminders
-- ----------------------------------------------------------------------------
-- VAT is filed monthly, so every expense must be complete (receipt or accepted
-- declaration) before the month closes. A daily job reminds each person of
-- their open items on set days (1st, 10th, 20th and the last 5 days).
-- This table records each day's run so a retried cron never sends twice.
-- Safe to re-run.
-- ============================================================================

create table if not exists public.month_end_reminder_runs (
  run_date    date primary key,            -- Addis Ababa calendar date
  recipients  int not null default 0,
  items       int not null default 0,
  created_at  timestamptz not null default now()
);

alter table public.month_end_reminder_runs enable row level security;

drop policy if exists month_end_reminder_runs_select on public.month_end_reminder_runs;
create policy month_end_reminder_runs_select on public.month_end_reminder_runs
  for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));
