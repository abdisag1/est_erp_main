-- ============================================================================
-- 0009 — Payment categories and approval routing for "the GM pays"
-- ----------------------------------------------------------------------------
-- 1. Every payment request has a category. Telegram and the company group are
--    for PURCHASES only; per diem, accommodation and payroll are raised on the
--    web app and never shared to the group.
-- 2. The GM (admin) makes the payments, and the approver may not also pay
--    (segregation of duties). So purchases are approved by finance up to
--    ETB 50,000 and by the finance manager above that — not by the GM.
--    (The finance manager may also approve anything routed to finance; the GM
--    can still approve in an emergency, but then someone else must pay.)
-- Safe to re-run.
-- ============================================================================

alter table public.payment_requests
  add column if not exists category text not null default 'purchase';

alter table public.payment_requests
  drop constraint if exists payment_requests_category_check;
alter table public.payment_requests
  add constraint payment_requests_category_check
  check (category in ('purchase', 'per_diem', 'accommodation', 'payroll', 'other'));

-- Over ETB 50,000: finance manager instead of admin.
update public.approval_thresholds
   set required_role = 'finance_manager'
 where kind = 'payment' and required_role = 'admin';

-- Requests already waiting on the admin move to the finance manager.
update public.payment_requests
   set current_approver_role = 'finance_manager'
 where current_approver_role = 'admin'
   and status in ('submitted', 'clarification');
