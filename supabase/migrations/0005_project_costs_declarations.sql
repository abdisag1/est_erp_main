-- ============================================================================
-- 0005 — Project costs include payment declarations made outside a payment
-- ----------------------------------------------------------------------------
-- Declarations linked to a payment request are already reflected through that
-- payment's receipt status. Declarations made on their own (e.g. paid from a
-- site cash float) were not counted anywhere; they now add to project spend.
-- New columns are appended so `create or replace view` keeps existing ones.
-- Safe to re-run.
-- ============================================================================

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
  coalesce(sum(pr.wht_amount) filter (where pr.status in ('paid', 'posted')), 0)      as wht_withheld,
  coalesce((select sum(d.amount) from public.payment_declarations d
             where d.project_id = p.id and d.payment_request_id is null and d.status = 'accepted'), 0)
                                          as declared_direct,
  coalesce((select sum(d.amount) from public.payment_declarations d
             where d.project_id = p.id and d.payment_request_id is null and d.status in ('submitted', 'lead_approved')), 0)
                                          as declared_direct_pending
from public.projects p
left join public.payment_requests pr on pr.project_id = p.id
group by p.id, p.name, p.status, p.budget;

grant select on public.project_costs to authenticated;
