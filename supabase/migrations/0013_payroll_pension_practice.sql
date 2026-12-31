-- ============================================================================
-- 0013 — Payroll follows the company's sheet
-- ----------------------------------------------------------------------------
-- * Payroll months are Ethiopian (Meskerem = 1 … Nehase = 12): payroll_runs
--   year/month are E.C. from now on (no schema change needed).
-- * Company practice: the 11% pension share is also deducted from the
--   employee's pay (net = gross − income tax − 7% − 11%). Untick to have the
--   company pay the 11% on top instead (as the pension law provides).
-- Safe to re-run.
-- ============================================================================
alter table public.payroll_settings
  add column if not exists deduct_employer_pension boolean not null default true;

-- Runs made before this migration were Gregorian months; void any unpaid drafts
-- so they are started again as Ethiopian months.
update public.payroll_runs
   set status = 'void', void_reason = 'Started before payroll moved to Ethiopian months'
 where status = 'draft' and year > 2025;
