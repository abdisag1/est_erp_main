# Telegram finance intake

The ERP accepts payment requests and approvals through a Telegram bot. Every
money action still runs through the same shared server logic as the web app
(`lib/finance-actions.ts`), so segregation-of-duties, routing and the audit
trail are identical regardless of channel.

## 1. Create the bot (BotFather)

1. In Telegram, open [@BotFather](https://t.me/BotFather).
2. Send `/newbot`, choose a name (e.g. `Ever Spark Finance`) and a username
   (e.g. `everspark_finance_bot`).
3. BotFather returns a **bot token** — this is `TELEGRAM_BOT_TOKEN`.
4. (Optional) `/setcommands` → paste:
   ```
   start - How to link your account
   link - Link your ERP account: /link <code>
   pay - Raise a new payment request
   declare - Declare a payment made without a receipt
   status - Show your open requests
   cancel - Cancel the current step
   linkgroup - (in the company group) Link this group to the ERP
   unlinkgroup - (in the company group) Unlink this group
   ```

## 2. Environment variables

Set these for the deployment (and in `.env.local` for local dev):

| Variable | Purpose |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Bot token from BotFather. |
| `TELEGRAM_WEBHOOK_SECRET` | Any random string. Telegram echoes it in the `X-Telegram-Bot-Api-Secret-Token` header; the webhook route rejects calls that don't match. |
| `NEXT_PUBLIC_SITE_URL` | Public base URL of the app, e.g. `https://erp.eversparktech.com`. Used to build the webhook URL. |
| `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME` | *(optional)* Bot username (no `@`) shown in the Settings → Telegram panel. |

The finance module also relies on the usual Supabase variables:
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`.

Generate a webhook secret with e.g. `openssl rand -hex 32`.

## 3. Register the webhook

Once the app is deployed with the variables above, register the webhook. Either:

- **In-app (admin):** `POST /api/telegram/set-webhook` while signed in as an
  admin. It calls Telegram's `setWebhook` with the correct URL and secret.
- **By hand:**
  ```bash
  curl -X POST "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
    -H 'Content-Type: application/json' \
    -d '{
      "url": "https://YOUR_SITE/api/telegram/webhook",
      "secret_token": "YOUR_WEBHOOK_SECRET",
      "allowed_updates": ["message", "callback_query", "my_chat_member"]
    }'
  ```

Verify with:
```bash
curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"
```

## 4. Link an account

Each user links their own Telegram once:

1. ERP → **Settings → Telegram → Generate link code**.
2. In Telegram, open the bot, `/start`, then `/link <code>` (the code is valid
   for 15 minutes).

The bot ignores every update from an unlinked Telegram account except `/start`
and `/link`. Identity is **only** ever taken from this mapping — never from the
Telegram-supplied name.

## 5. Using it

- **Raise a request:** `/pay` → amount → purpose → pick a project (or skip) →
  send a photo/file of the proforma or receipt (or `/skip`). The request is
  created with `source_channel = 'telegram'` and routed to the correct approver.
- **Approve:** linked approvers receive the request with inline
  **✅ Approve / ❓ Clarify / ❌ Reject** buttons. Reject/Clarify prompt for a
  short reason. The action enforces the same role + segregation-of-duties +
  status rules as the web app and is written to `payment_events`.
- **Track:** `/status` lists your open requests.
- **Answer a clarification:** tap **💬 Reply** on the clarification message and
  send the answer (a photo or file can go first; a caption counts as the answer).
- **Add a file to a request:** send a photo or file with the reference in the
  caption, e.g. `PR-2026-000014 receipt`. Works in a private chat and in the
  linked company group.

## Purchases only

Every payment request has a category. **Purchases** go through Telegram and
the company group. **Per diem, accommodation, payroll and other** are raised on
the web app: their notifications are in-app only, the bot never posts them, and
a file captioned with their reference in the group is refused.

## Approving and paying

- Up to ETB 50,000 → **finance** approves (the finance manager may too).
- Over ETB 50,000 → the **finance manager** approves.
- The **GM pays**. The person who approved a request can never pay it; the GM
  can still approve in an emergency, but then someone else pays.

When a purchase is approved, finance and the GM (except the approver) get
**💸 Ready to pay** with a **💵 Mark paid** button. Tapping it:

1. asks for the **bank transfer screenshot** (photo or PDF) → saved as proof,
   filed to Drive;
2. asks for the **transfer reference** (FT…; `/skip` for cheque or cash);
3. asks for the **BPV / cheque number** when over ETB 30,000, and the
   **withholding receipt number** when tax is withheld;
4. marks it paid and sends the screenshot to the **requester** and to the
   **company group**, asking the requester for the supplier receipt.

Paying on the web app shares the screenshot the same way.

## Supplier receipt

The requester's "Paid" message has a **🧾 Send receipt** button (or they post
the receipt photo with the reference in the caption, privately or in the
group). The bot then asks, in the private chat, for what is printed on it —
nobody and nothing reads the photo automatically:

1. receipt number;
2. supplier name (`/skip` uses the vendor on the request);
3. supplier TIN (`/skip` uses the vendor's, or none);
4. receipt date, **Gregorian**, DD/MM/YYYY (`/skip` = today);
5. amount before VAT;
6. VAT — buttons for 15% or none, or type the amount.

The receipt is saved (feeding the VAT report and the expense register), the
same receipt can't be claimed twice, and a difference of more than 1 ETB from
the request amount is flagged. For purchases the receipt is shared in the
group: the photo with supplier, number and total, or — when it was posted in
the group — a "🧾 Recorded" reply under it. The requester or finance can do this.

## Declaring a payment without a receipt (`/declare`)

For small payments with no receipt (casual labour, local transport, site
fees, loading), up to the declaration limit (ETB 3,000 in Settings → tax).
Private chat only. Start with `/declare`, or **📝 No receipt** on the "Paid"
message (then it is linked to that request and its project). The bot asks for
the amount, who was paid (name, phone — `/skip`), the kind of payment
(buttons), what it was for, where (`/skip`), the date (`/skip` = today), the
project (buttons; skipped when linked), and an optional evidence photo, then
shows a summary to **✅ Submit** or **✖ Cancel**.

Approval, same rules as the web app:

1. the **project lead**, else the declarer's **line manager** (the GM stands in
   when there is neither) gets **✅ Approve / ❌ Reject**;
2. then **finance** and the GM — never the declarer or the person who approved —
   get **✅ Accept / ❌ Reject**;
3. the declarer is told on Telegram when it is accepted or rejected (with the
   reason).

Nobody approves their own declaration; a second declaration to the same payee
on the same day is flagged as a possible split. Declarations are not posted to
the group (they name individuals and their phone numbers).

## 6. Group mode (the company group)

Approvals, amounts and `/pay` stay in private chats. In the company group the
bot only:

- attaches photos/files whose caption names a request (`PR-2026-000014 receipt`,
  `PR-2026-000014 bank transfer`) and replies "📎 Saved to … as …";
- posts a short notice when a payment is paid, asking the requester for the
  receipt (no amounts);
- answers its own commands (`/pay`, `/status` point people to the private chat).

Everything else in the group is ignored, and groups that are not linked are
ignored.

**Document type** comes from the caption: *receipt, invoice, proforma, bank /
transfer / screenshot / FT…, WHT / withholding, BPV, contract, GRN*. With no
keyword: finance posting on an approved/paid request → bank transfer
screenshot; anyone else → receipt (proforma before approval).

**Who can attach:** the requester, the project lead, and finance / finance
manager / admin. One reference per caption; in an album only the captioned
photo is saved, so caption each photo.

### Set it up (once)

1. Run migration `0008_telegram_groups.sql`.
2. BotFather → `/setprivacy` → pick the bot → **Disable**. Without this the bot
   never sees photos posted in the group. (The bot still ignores everything
   that is not a command or a captioned file with a reference.)
3. Add the bot to the company group. If it was already in the group, **remove
   it and add it again**: the privacy change only applies on re-adding.
4. In the group, the GM or finance manager (linked accounts) sends `/linkgroup`.
5. Re-register the webhook (`POST /api/telegram/set-webhook`) so Telegram tells
   the ERP when the bot is removed from a group.
6. Optional but recommended: BotFather → `/setjoingroups` → **Disable**, so
   nobody can add the bot to other groups.

`/unlinkgroup` (GM or finance manager) stops the bot working in that group.
Removing the bot from the group also unlinks it.

## Security notes

- The webhook secret is verified on **every** call.
- Telegram identity is trusted only through the linked `profiles.telegram_user_id`.
- All money actions go through `lib/finance-actions.ts` and are logged to the
  append-only `payment_events` table.
- Receipts are uploaded to the **private** `payment-documents` bucket and served
  via short-lived signed URLs.
