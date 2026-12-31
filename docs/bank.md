# Bank & cash

Sidebar → **Bank & cash** (finance, finance manager, GM). Needs migration
`0011_bank_balances.sql`.

## Set up once

1. **Add account** for every bank account and the petty-cash box
   (Coopbank – main is already there; edit it).
2. For each, set **Tracking starts (month)** and the **balance at the start of
   that month**: the previous month's closing balance on the statement.

## When paying

- Web: **Mark paid** has a **Paid from** choice.
- Telegram: after the references, the bot asks **Paid from which account?**
  with a button per bank.
- With only one bank account, bank transfers and cheques are put on it
  automatically and nobody is asked. Petty cash, Telebirr and "other" don't
  need an account but can have one.
- Payments already marked paid before 0011 that were bank transfers or
  cheques were put on Coopbank. Others show **Choose…** in the *Money out*
  list: pick the account there. The same works for collections.

## Every month

Open the month, and for each account type from the statement (or cash count):

- **Ending balance** (required), and optionally the statement's **total out**
  and **total in** for the month.

The card then shows:

| Line | Meaning |
| --- | --- |
| Opening | last month's statement balance if entered, otherwise the opening balance + everything recorded since tracking started |
| + Money in | collections recorded into the account |
| − Money out | payments recorded from the account (what was transferred: after withholding) |
| Expected ending balance | opening + in − out |
| Difference | statement ending balance − expected. Less in the bank than expected usually means spending that was never recorded, bank charges, or tax paid |
| Money out difference | statement total out − recorded out: the unrecorded spending, directly |

Things that move money but are not payment requests show up as differences:
bank charges, withholding and VAT paid to the tax office, transfers between
your own accounts, payroll paid outside the ERP. Note them on the card.

Each month opens from the last statement balance, so one month's difference
does not carry into the next.
