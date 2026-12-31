# Payroll, per diem and accommodation

Needs migration `0012_payroll_per_diem.sql`. Sidebar → **Payroll** (finance,
finance manager, GM). Nothing here goes to Telegram groups.

## Employees (once)

Payroll → **Employees** → **Add employee**: name, position, basic salary,
allowances, TIN, pension number, bank and account number, start date.

- **Taxable allowance**: housing, position, any allowance that is taxed.
- **Tax-free allowance**: only the part the law exempts (e.g. transport within
  the limit). Anything above the limit goes in taxable allowance.
- **Pension applies**: untick for staff not covered (e.g. short contracts).
- Set an **end date** (or untick Active) when someone leaves.

## Every month

1. **Start payroll** for the month. Everyone active that month is included;
   people who started or left during the month get the days they were employed.
2. Edit the month's figures in the table (they save when you leave a cell):
   days worked, allowances, overtime, other taxable pay, salary advance and
   other deductions.
3. Check the totals, the **Register CSV** and the **Payslips** (print or save as PDF).
4. **Finalise**. The figures are frozen and three payment requests are raised
   on the Finance page:
   - net salaries (pay with the **Bank transfer list**),
   - employment income tax (to the tax office by the end of the next month),
   - pension, 7% employee + 11% employer (to the pension agency).
   They are approved, marked paid (with the account paid from) and appear on
   the Bank & cash page, the expense register and the reports like any other
   payment. Over ETB 30,000 the usual BPV / cheque number is asked when paying.
5. A finalised payroll can be **voided** while none of its payments is paid
   (its requests are cancelled); then start it again.

The **Tax reports** page shows, per month, the income tax and pension to
remit from the finalised payroll.

## How it is calculated

| | |
| --- | --- |
| Basic earned | basic salary × days worked ÷ 30 |
| Taxable income | basic earned + taxable allowance + overtime + other taxable pay |
| Gross | taxable income + tax-free allowance |
| Income tax | monthly brackets on the taxable income (below) |
| Pension | 7% employee and 11% employer, on the basic earned |
| Net pay | gross − income tax − 7% pension − advance − other deductions |

Monthly employment income tax used (Income Tax Proclamation as amended in 2025):

| Taxable income (ETB) | Rate | Deduct |
| --- | --- | --- |
| 0 – 2,000 | 0% | 0 |
| 2,001 – 4,000 | 15% | 300 |
| 4,001 – 7,000 | 20% | 500 |
| 7,001 – 10,000 | 25% | 850 |
| 10,001 – 14,000 | 30% | 1,350 |
| over 14,000 | 35% | 2,050 |

**Check these against the current law with your accountant.** They and the
pension rates are stored in the `payroll_settings` table (Supabase → Table
editor) and can be changed there without a new release; drafts pick up the
change the next time a cell is edited, finalised payrolls never change.

## Per diem and accommodation

Finance → **New request** → category **Per diem** or **Accommodation**. Enter
the traveller, destination, dates and the rate per day (per diem: days ×
rate) or per night (accommodation: nights × rate); the amount and purpose fill
in. For a hotel invoice, type the invoice amount and attach it instead. These
use the accounts *Per Diem* (600003001) and *Travel Accommodation* (600004001)
unless you pick another, and stay off the Telegram group.

Payroll can't be requested this way: it comes from the Payroll page.
