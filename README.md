# EverSpark ERP

Internal ERP for Ever Spark Technologies PLC: sales funnel, projects and tasks, KPIs, social publishing, SMS and email, calendar, leave, and finance (payment requests, expense register, bank reconciliation and monthly VAT reporting, filed into the Finance Google Drive and usable from Telegram).

Product requirements: [EverSpark ERP PRD](https://claude.ai/artifact/8gdMeH3uJQpzZ1ejPPKELL).

## Stack

Next.js 16 (App Router) · React 19 · Tailwind 4 · Supabase (Postgres, Auth, Storage) · Vercel · Google Drive API · Telegram (grammY).

## Run locally

```bash
npm install
cp .env.example .env.local   # fill in the Supabase values at least
npm run dev                  # http://localhost:3000
```

## Deploy

See [docs/deployment.md](docs/deployment.md) — Supabase migrations, Vercel project, Google Drive service account and Telegram bot.

## Build phases

| Phase | Scope | Status |
| --- | --- | --- |
| 1. Foundation | Carried-over modules, base schema as migrations, Finance Manager role, line managers, Drive service account, Vercel + Supabase environments | In progress |
| 2. Money out | Payments + receipts, payment declarations (max ETB 3,000), withholding, project cost view, Telegram capture | Planned |
| 3. Money in + bank | Sales invoices, collections, bank screenshots, statement import, monthly reconciliation | Planned |
| 4. VAT and income | Sales and purchase registers, monthly VAT and withholding pack, income summary | Planned |
