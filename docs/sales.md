# Sales & collections (Sales & AR)

Web app only, for finance, the finance manager and the GM (sidebar → **Sales & AR**).

## Invoices

Invoices are **issued on the fiscal machine or the authorised invoice pad**. The
ERP only records them: **Record invoice** → number exactly as printed, date,
customer, what was sold, goods/service, project, revenue account, amount
before VAT, VAT (15% filled in; untick if no VAT), optional due date and a
photo/scan of the copy.

- The same invoice number can't be recorded twice.
- If the customer is a **withholding agent** (ticked on the customer), the
  expected 3% withholding is shown (goods over ETB 20,000, services over
  ETB 10,000, from Settings → tax).
- A recorded invoice isn't edited: **Void** it with a reason and record it again.
  An invoice with money against it can't be voided until those collections are voided.

## Money received

**Money received** → customer, date, amount received, amount withheld (with the
certificate number), method, bank account (Coopbank), FT/cheque reference,
then how it applies to the customer's open invoices — **oldest first** by
default, each line can be changed. What isn't applied stays as an **advance**
on the customer. Attach the bank advice and the withholding certificate.

An invoice is settled by cash + withholding: e.g. invoice 115,000 = 112,000
received + 3,000 withheld. Status moves Open → Partly paid → Paid on its own.
Voiding a collection (e.g. recorded twice, bounced cheque) reopens its invoices.
The same transaction reference can't be recorded twice.

## Files

Copies go to the private storage bucket and are filed to Google Drive:
invoice copies and withholding certificates to **Accounts receivable**,
bank advices to **Cash & bank**, each in YYYY/MM folders. Failed filings are
retried by the daily cron.

## Set up

Run migration `0010_sales_collections.sql`. It adds the account
100002003 *Bank – Cooperative Bank of Oromia* and the bank account
"Coopbank – main" (fill in the account number later).
