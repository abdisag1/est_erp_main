# Payroll, per diem and accommodation

Needs migrations `0012_payroll_per_diem.sql` and `0013_payroll_pension_practice.sql`.
Payroll months are **Ethiopian** (e.g. Hidar 2019 E.C. = 10 Nov – 9 Dec 2026). Sidebar → **Payroll** (finance,
finance manager, GM). Nothing here goes to Telegram groups.

## Employees (once)

Payroll → **Employees** → **Add employee**: name, position, basic salary,
allowances, TIN, pension number, bank and account number, start date.

- **Transport (tax-free)**: the transport allowance, up to the legal limit.
- **House & other allowance (taxable)**: house allowance and anything taxed.
- **Pension applies**: untick for staff not covered (e.g. short contracts).
- Set an **end date** (or untick Active) when someone leaves.

## Every month

1. **Start payroll** for the Ethiopian month. Everyone active that month is included;
   people who started or left during the month get the days they were employed.
2. Edit the month's figures in the table (they save when you leave a cell):
   days worked, allowances, overtime, other taxable pay, salary advance and
   other deductions.
3. Print the documents (or save them as PDF):
   - **Payroll sheet (tax)**: the full sheet with taxed salary, income tax,
     7% and 11% pension, total deduction and net pay, for the tax office.
   - **Bank sheet**: names, account numbers and net pay, for the bank.
   - **Payslips**, one per employee.
   Both sheets carry the Prepared / Checked / Issued signature blocks.
4. **Finalise**. The figures are frozen and three payment requests are raised
   on the Finance page:
   - net salaries (pay with the **Bank transfer list**),
   - employment income tax (to the tax office by the end of the next month),
   - pension, 7% employee + 11% employer (to the pension agency).
   They are approved, marked paid (with **Paid from**: the account the money
   left), which takes them off that account's balance on the Bank & cash page,
   and they appear in the expense register and the reports like any other
   payment. Over ETB 30,000 the usual BPV / cheque number is asked when paying.
5. A finalised payroll can be **voided** while none of its payments is paid
   (its requests are cancelled); then start it again.

The **Tax reports** page shows, per month, the income tax and pension to
remit from the finalised payroll.

## The law it follows

Income tax uses the monthly rates of the **Income Tax (Amendment)
Proclamation No. 1395/2017** (Federal Negarit Gazette No. 64, 1 September
2025), Art. 11, which apply to employment income from 8 July 2025
(Hamle 1, 2017 E.C.). The app refuses to finalise a payroll if the brackets
in `payroll_settings` differ from those rates, or if a line was worked out
with other rates.

Every amount carries a comment saying how it follows the law:

- the column headings on the payroll, and the employee form, explain how
  each amount is treated (taxed or tax-free, part of the pension base or not);
- the employee form previews a full month's pay with its comments;
- **how** beside each employee lists the working: taxed salary, the tax band
  and formula (taxed salary × rate − deduction), pension, deductions, and a
  reminder that pay over 50,000 must go by bank transfer or cheque (Art. 81);
- payslips print the same comments, and the payroll sheet notes the rates;
- the income tax payment request names the proclamation and article.

## How it is calculated

| | |
| --- | --- |
| Basic earned | basic salary × days worked ÷ 30 |
| Taxed salary | basic earned + house & other allowance + overtime + other taxable pay |
| Gross | taxed salary + transport |
| Income tax | monthly brackets on the taxed salary (below) |
| Pension | 7% and 11% on the basic earned |
| Net pay | gross − income tax − 7% − 11% − advance − other deductions |

Net pay follows the company's sheet: **both pension shares come out of the
employee's pay**. The pension law has the company pay the 11% on top; to
switch to that, set `deduct_employer_pension` to false in `payroll_settings`.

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
