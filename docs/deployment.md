# Deploying EverSpark ERP

Stack: GitHub (`abdisag1/est_erp_main`) → Vercel (hosting) + Supabase (database, auth, storage) + Google Drive (Finance shared drive) + Telegram (finance bot).

Do the steps in order. Steps 1–3 are enough for a working app; 4 and 5 switch on Drive filing and Telegram.

## 1. Supabase

1. Create a project at [supabase.com](https://supabase.com) (region closest to Addis Ababa, e.g. `eu-central-1`).
2. Open **SQL Editor** and run each file in `supabase/migrations/` **in order**:
   1. `0000_base_schema.sql` — profiles, leads, tasks, projects, KPIs, social, communication, leave, notifications
   2. `0001_finance_phase1.sql` — payment requests, documents, audit log, vendors, chart of accounts
   3. `0002_telegram_intake.sql` — Telegram account linking
   4. `0003_phase1_foundation.sql` — line managers, Finance Drive folder map
   5. `0004_phase2_money_out.sql` — tax settings (VAT 15%, withholding 3%), supplier receipts, payment declarations (max ETB 3,000), Drive filing status, project cost view
   6. `0005_project_costs_declarations.sql` — project costs count accepted declarations made outside a payment
   7. `0006_expense_register_sheets.sql` — where each year's Google Sheets expense register lives
   8. `0007_month_end_reminders.sql` — month-end reminder runs (one per day)
   9. `0008_telegram_groups.sql` — the company Telegram group(s) the bot works in
   10. `0009_purchase_category_routing.sql` — payment categories (only purchases go to Telegram) and finance manager approval over ETB 50,000
   11. `0010_sales_collections.sql` — customers, sales invoices, collections (with withholding certificates) and the Cooperative Bank of Oromia account
   12. `0011_bank_balances.sql` — which account each payment went through, opening balances and monthly statement balances (Bank & cash page)
   13. `0012_payroll_per_diem.sql` — employees, monthly payroll (income tax, pension, payslips) and trip details for per diem / accommodation
   14. `0013_payroll_pension_practice.sql` — payroll by Ethiopian month, and the 11% pension deducted from pay as on the company sheet

   (With the Supabase CLI instead: `supabase link --project-ref <ref>` then `supabase db push`.)
3. **Authentication → URL Configuration**: set *Site URL* to the production URL (e.g. `https://est-erp-main.vercel.app`) and add `https://*.vercel.app/**` and `http://localhost:3000/**` to *Redirect URLs*.
4. **Project Settings → API**: copy the URL, the `anon` key and the `service_role` key for step 2.

The **first person to sign up becomes an active admin** automatically. Everyone after that lands on the pending page until an admin approves them in **Settings → Team**.

## 2. Vercel

1. [vercel.com/new](https://vercel.com/new) → import `abdisag1/est_erp_main`. Framework: Next.js (detected). No build settings to change.
2. Add the environment variables from `.env.example` for **Production** and **Preview**. Minimum to boot:
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`.
3. Deploy. Every push to `main` redeploys production; every pull request gets a preview URL.
4. Put the final production URL back into Supabase (step 1.3) and into `NEXT_PUBLIC_SITE_URL` / `NEXT_PUBLIC_APP_URL`, then redeploy.

## 3. Smoke test (Phase 1 gate)

Sign up as the first user (becomes admin), then check each carried-over module loads and saves:
Dashboard, Sales Funnel, Tasks (create a project + task), KPIs, Social (draft), Communication, Calendar, Leave (request + approve), Settings (approve a second test user, set a line manager).

## 4. Google Drive (Finance shared drive)

1. In [Google Cloud Console](https://console.cloud.google.com): create (or pick) a project → **APIs & Services → Enable APIs** → enable **Google Drive API**.
2. **IAM & Admin → Service Accounts → Create**, e.g. `evsp-erp-drive`. No roles needed. Open it → **Keys → Add key → JSON** and download the file.
3. In Google Drive, open the Finance shared drive → **Manage members** → add the service account's email as **Content Manager**.
4. In Vercel, set `GOOGLE_SERVICE_ACCOUNT_JSON` to the key file's contents (or its base64: `base64 -w0 key.json`). Redeploy.
5. In the app: **Settings → Team** shows "Connected to …" when it works.

Folder IDs live in the `drive_folders` table (seeded in `0003`), so a folder can be repointed without a deploy.

Every finance upload is stored in Supabase first, then copied to Drive right after the request finishes:
project receipts, invoices, declarations and bank screenshots go to `Projects & Operations/<project>/YYYY/MM`, everything else to its document-type folder.
Anything that could not be filed (Drive not set up yet, or an error) is retried by a daily Vercel Cron (`vercel.json`, 03:00 UTC, up to 5 tries).
6. In Vercel, set `CRON_SECRET` to a long random string (e.g. `openssl rand -hex 32`). Vercel sends it to the cron route automatically.

### Expense register (Google Sheets)

7. In the same Google Cloud project, **APIs & Services → Enable APIs** → enable **Google Sheets API**. No new key or env var: it uses the same service account.

The app keeps one spreadsheet per year, **Expense Register YYYY**, in `02 – Budgeting & Reporting` (created on the first sync):
- **Projects** tab — budget, paid, committed, declared and budget left per project.
- **01 Jan … 12 Dec** tabs — every paid/posted payment and every accepted declaration made without a payment, by date paid (Addis Ababa time), with VAT, withholding, receipt numbers and a Drive link.

It refreshes after each payment action, receipt change, declaration and budget change, and nightly with the Drive cron (this month, plus last month during the first 10 days).
Finance → **Project costs** shows the link, the last sync, and **Sync now** for any month (use it to fill earlier months).
The ERP is the source of truth: anything typed into the sheet is overwritten on the next sync.

### Month-end reminders

VAT is filed monthly, so every expense must be complete before the month closes. The Finance page shows a countdown from the 1st ("December closes in 25 days") and each person's open items:
- **Paid without a receipt** → the requester (add the receipt or declare it)
- **Declarations to approve** → the project lead, else the declarer's line manager, else finance
- **Declarations to accept** → finance (not the person who approved as lead)
- **Paid, ready to post** → finance (receipt complete, not yet posted)

Items from a month that has already closed are marked **LATE**.
A second Vercel Cron (`/api/finance/month-end/run`, 04:00 UTC = 07:00 Addis Ababa) sends each person their list in-app and on Telegram on the **1st, 10th, 20th and each of the last 5 days** of the month, once per day. It uses the same `CRON_SECRET`. The GM or finance manager can also click **Send reminders now** (needed on previews, where Vercel Cron does not run).
Set `NEXT_PUBLIC_SITE_URL` so the reminders include a link to the Finance page.

Never commit the key file. `.env*` files are git-ignored.

## 5. Telegram

See [telegram.md](./telegram.md): create the bot with BotFather, set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME`, redeploy, then register the webhook as an admin with `POST /api/telegram/set-webhook`.

## Roles

| Role | Value in `profiles.role` |
| --- | --- |
| General Manager | `admin` |
| Admin and Finance Manager | `finance_manager` |
| Finance officer / accountant | `finance` |
| Operations staff | `operations` |
| Sales and marketing | `sales_marketing` |

Line managers are any user with **Is a line manager** ticked in Settings → Team; each person can have one line manager.
