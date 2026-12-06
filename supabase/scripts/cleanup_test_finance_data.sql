-- =============================================================================
-- Clean up finance test data before real use
-- =============================================================================
-- Removes every payment request, document record, supplier receipt,
-- declaration, payment event and finance notification, then restarts the
-- PR-/DC- numbering at 000001.
--
-- KEPT: users, projects, vendors, tax settings, Drive folders, approval
-- thresholds, cost centres, chart of accounts, and every non-finance module.
--
-- Run in Supabase → SQL Editor, in two steps:
--   STEP 1 (preview) — the SQL Editor shows only the last result, so select
--                      each preview query and run it on its own.
--   STEP 2 (delete)  — run only when the preview shows nothing real.
--
-- Files are not deleted by SQL:
--   * Supabase Storage → bucket "payment-documents": delete its folders by hand.
--   * Google Drive: the STEP 1 list gives each filed copy's link; delete them there.
-- =============================================================================


-- ---------------------------------------------------------------------------
-- STEP 1 — PREVIEW (changes nothing)
-- ---------------------------------------------------------------------------
select 'payment_requests'     as what, count(*) from public.payment_requests
union all select 'payment_documents',    count(*) from public.payment_documents
union all select 'supplier_receipts',    count(*) from public.supplier_receipts
union all select 'payment_declarations', count(*) from public.payment_declarations
union all select 'payment_events',       count(*) from public.payment_events
union all select 'finance notifications', count(*) from public.notifications
  where task_id is null and (message ~ '\m(PR|DC)-\d{4}-\d{6}\M');

-- Every request, so you can confirm none of them is real
select reference, status, amount, purpose, created_at
from public.payment_requests order by created_at;

-- Declarations made without a payment request
select reference, status, amount, payee_name, created_at
from public.payment_declarations where payment_request_id is null order by created_at;

-- Copies filed in Google Drive — delete these by hand after STEP 2
select pr.reference, d.kind, d.file_name, d.drive_url
from public.payment_documents d
join public.payment_requests pr on pr.id = d.payment_request_id
where d.drive_url is not null
order by d.created_at;

-- Projects carrying test budgets or leads (kept; reset in STEP 2 is optional)
select name, budget, lead_id from public.projects
where budget is not null or lead_id is not null;


-- ---------------------------------------------------------------------------
-- STEP 2 — DELETE (all or nothing)
-- ---------------------------------------------------------------------------
begin;

delete from public.notifications
  where task_id is null and (message ~ '\m(PR|DC)-\d{4}-\d{6}\M');

delete from public.payment_declarations;   -- before requests (FK is set null)
delete from public.supplier_receipts;      -- cascades anyway; explicit for clarity
delete from public.payment_events;
delete from public.payment_documents;
delete from public.payment_requests;

-- Next request is PR-<year>-000001, next declaration DC-<year>-000001
alter sequence public.payment_request_seq     restart with 1;
alter sequence public.payment_declaration_seq restart with 1;

-- Optional: clear budgets / leads set during testing. Remove the leading
-- "-- " to run it.
-- update public.projects set budget = null, lead_id = null;

commit;
