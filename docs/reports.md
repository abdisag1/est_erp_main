# Tax & income reports

Sidebar → **Tax reports** (finance, finance manager, GM). Pick a month, or
**Year to date**. It opens on last month during the first ten days of a month
(while that VAT return is prepared), otherwise on this month. Every section
has a **CSV** button (opens in Excel).

Built from what is already recorded — nothing to enter here. Dates are
Gregorian, Addis Ababa time, the same as the expense register.

| Section | Comes from | Dated by |
| --- | --- | --- |
| Sales VAT register (output VAT) | Sales & AR invoices (void ones left out) | invoice date |
| Purchase VAT register (input VAT) | supplier receipts recorded on payments | receipt date |
| Withholding deducted from suppliers — to remit | paid requests with withholding | date paid |
| Withholding deducted by customers — credits | collections with a certificate | date received |
| Income summary | invoices (revenue) and paid requests + accepted declarations (spending), before VAT | invoice / payment date |

- **VAT payable** = output VAT − input VAT. A negative result is shown as a
  credit to carry forward.
- **Input VAT counts only receipts that show the supplier's TIN.** Receipts
  without one are listed with a "No TIN" flag and their VAT is shown
  separately, not claimed. Fix the receipt (add the TIN) if the supplier has one.
- Withholding rows without a **withholding receipt number** are flagged
  "Missing" and counted on the tile.
- The income summary is a management view, not a full profit and loss: no
  depreciation, accruals or stock movements. Spending is grouped by the
  account chosen on each payment request.
