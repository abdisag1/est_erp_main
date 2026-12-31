/**
 * Phase 4 — monthly tax and income reports, built from what is already
 * recorded (no new tables):
 *
 *   Sales VAT register      sales_invoices (not void), by invoice date
 *   Purchase VAT register   supplier_receipts, by receipt date
 *   WHT we deducted         paid payment requests with withholding, by date paid
 *   WHT deducted from us    active collections with withholding, by date received
 *   Income summary          revenue (invoices before VAT) against spending
 *                           (paid requests before VAT + accepted declarations)
 *
 * Periods are Gregorian calendar dates in Addis Ababa time (UTC+3), the same
 * rule as the expense register, so the two always agree.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

const ADDIS_OFFSET_MS = 3 * 60 * 60 * 1000
const round2 = (n: number) => Math.round(n * 100) / 100
const sum = <T>(rows: T[], f: (r: T) => number) => round2(rows.reduce((s, r) => s + (Number(f(r)) || 0), 0))

export interface Period { from: string; to: string } // inclusive YYYY-MM-DD

/** Timestamp bounds of an inclusive date range, in Addis Ababa time. */
export function periodBounds(p: Period): { startIso: string; endIso: string; nextDay: string } {
  const [fy, fm, fd] = p.from.split('-').map(Number)
  const [ty, tm, td] = p.to.split('-').map(Number)
  const start = Date.UTC(fy, fm - 1, fd) - ADDIS_OFFSET_MS
  const end = Date.UTC(ty, tm - 1, td + 1) - ADDIS_OFFSET_MS
  const nextDay = new Date(Date.UTC(ty, tm - 1, td + 1)).toISOString().slice(0, 10)
  return { startIso: new Date(start).toISOString(), endIso: new Date(end).toISOString(), nextDay }
}

export function addisDate(iso: string): string {
  return new Date(new Date(iso).getTime() + ADDIS_OFFSET_MS).toISOString().slice(0, 10)
}

/** A month (1–12) as a period. */
export function monthPeriod(year: number, month: number): Period {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const mm = String(month).padStart(2, '0')
  return { from: `${year}-${mm}-01`, to: `${year}-${mm}-${String(last).padStart(2, '0')}` }
}

/**
 * The month the reports page opens on: last month during the first ten days
 * (while its VAT return is being prepared), otherwise this month.
 */
export function defaultReportPeriod(now: Date = new Date()): Period {
  const d = new Date(now.getTime() + ADDIS_OFFSET_MS)
  let year = d.getUTCFullYear()
  let month = d.getUTCMonth() + 1
  if (d.getUTCDate() <= 10) { month -= 1; if (month === 0) { month = 12; year -= 1 } }
  return monthPeriod(year, month)
}

export function isValidPeriod(p: Partial<Period>): p is Period {
  const ok = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))
  return ok(p.from) && ok(p.to) && p.from! <= p.to! &&
    Date.parse(p.to!) - Date.parse(p.from!) <= 366 * 86_400_000
}

// ── Row shapes ──────────────────────────────────────────────────────────────
export interface SalesVatRow {
  date: string; invoice_number: string; customer: string; customer_tin: string | null
  description: string; before_vat: number; vat: number; total: number
}
export interface PurchaseVatRow {
  date: string; receipt_number: string; supplier: string; supplier_tin: string | null
  payment_ref: string | null; before_vat: number; vat: number; total: number
  /** Input VAT can only be claimed on a receipt that shows the supplier's TIN. */
  claimable: boolean
}
export interface WhtPaidRow {
  date: string; payment_ref: string | null; supplier: string; supplier_tin: string | null
  supply_type: string | null; base: number; wht: number; wht_receipt_number: string | null
}
export interface WhtReceivedRow {
  date: string; collection_ref: string | null; customer: string; customer_tin: string | null
  certificate_number: string | null; received: number; wht: number
}
export interface IncomeLine { code: string | null; name: string; amount: number }

export interface TaxReport {
  period: Period
  salesVat: SalesVatRow[]
  purchaseVat: PurchaseVatRow[]
  whtPaid: WhtPaidRow[]
  whtReceived: WhtReceivedRow[]
  vat: { output: number; input: number; inputNotClaimable: number; payable: number; credit: number }
  wht: { toRemit: number; missingReceipts: number; credits: number }
  income: {
    revenue: IncomeLine[]; revenueTotal: number
    expenses: IncomeLine[]; expenseTotal: number
    net: number
    cashIn: number; cashOut: number
  }
  /** Finalised payrolls for the months in the period: income tax and pension to remit */
  payroll: {
    rows: PayrollTaxRow[]
    tax: number
    pension: number
  }
}

export interface PayrollTaxRow {
  month: string
  employees: number | null
  gross: number
  tax: number
  pension_employee: number
  pension_employer: number
}

// ── Raw rows as selected ────────────────────────────────────────────────────
export interface RawData {
  invoices: { invoice_date: string; invoice_number: string; description: string; amount_before_vat: number; vat_amount: number
    revenue_coa_code: string | null; customer: { name: string; tin: string | null } | null }[]
  receipts: { receipt_date: string; receipt_number: string; supplier_name: string; supplier_tin: string | null
    amount_before_vat: number; vat_amount: number; payment_request: { reference: string | null } | null }[]
  payments: { paid_at: string; reference: string | null; amount: number; vat_amount: number | null; amount_before_vat: number | null
    wht_amount: number | null; net_payable: number | null; supply_type: string | null; wht_receipt_number: string | null
    coa_code: string | null; vendor: { name: string; tin: string | null } | null }[]
  declarations: { amount: number }[]
  collections: { received_date: string; reference: string | null; amount: number; wht_amount: number
    wht_certificate_number: string | null; customer: { name: string; tin: string | null } | null }[]
  accounts: { code: string; name: string }[]
  /** Finalised payroll runs whose month is in the period (optional: migration 0012) */
  payroll?: { year: number; month: number; total_gross: number; total_tax: number
    total_pension_employee: number; total_pension_employer: number }[]
}

/** Pure: turn the raw rows into the report. Exported for tests. */
export function summarise(period: Period, raw: RawData): TaxReport {
  const accountName = new Map(raw.accounts.map((a) => [a.code, a.name]))
  const byDate = <T extends { date: string }>(a: T, b: T) => a.date.localeCompare(b.date)

  const salesVat: SalesVatRow[] = raw.invoices.map((i) => ({
    date: i.invoice_date,
    invoice_number: i.invoice_number,
    customer: i.customer?.name ?? '',
    customer_tin: i.customer?.tin ?? null,
    description: i.description,
    before_vat: Number(i.amount_before_vat),
    vat: Number(i.vat_amount),
    total: round2(Number(i.amount_before_vat) + Number(i.vat_amount)),
  })).sort(byDate)

  const purchaseVat: PurchaseVatRow[] = raw.receipts.map((r) => ({
    date: r.receipt_date,
    receipt_number: r.receipt_number,
    supplier: r.supplier_name,
    supplier_tin: r.supplier_tin,
    payment_ref: r.payment_request?.reference ?? null,
    before_vat: Number(r.amount_before_vat),
    vat: Number(r.vat_amount),
    total: round2(Number(r.amount_before_vat) + Number(r.vat_amount)),
    claimable: !!r.supplier_tin?.trim(),
  })).sort(byDate)

  const paid = raw.payments.map((p) => {
    const amount = Number(p.amount)
    const vat = Number(p.vat_amount ?? 0)
    const before = p.amount_before_vat != null ? Number(p.amount_before_vat) : round2(amount - vat)
    return { ...p, amount, vat, before, wht: Number(p.wht_amount ?? 0), net: p.net_payable != null ? Number(p.net_payable) : round2(amount - Number(p.wht_amount ?? 0)) }
  })

  const whtPaid: WhtPaidRow[] = paid.filter((p) => p.wht > 0).map((p) => ({
    date: addisDate(p.paid_at),
    payment_ref: p.reference,
    supplier: p.vendor?.name ?? '',
    supplier_tin: p.vendor?.tin ?? null,
    supply_type: p.supply_type,
    base: p.before,
    wht: p.wht,
    wht_receipt_number: p.wht_receipt_number?.trim() || null,
  })).sort(byDate)

  const whtReceived: WhtReceivedRow[] = raw.collections.filter((c) => Number(c.wht_amount) > 0).map((c) => ({
    date: c.received_date,
    collection_ref: c.reference,
    customer: c.customer?.name ?? '',
    customer_tin: c.customer?.tin ?? null,
    certificate_number: c.wht_certificate_number,
    received: Number(c.amount),
    wht: Number(c.wht_amount),
  })).sort(byDate)

  const output = sum(salesVat, (r) => r.vat)
  const input = sum(purchaseVat.filter((r) => r.claimable), (r) => r.vat)
  const inputNotClaimable = sum(purchaseVat.filter((r) => !r.claimable), (r) => r.vat)
  const diff = round2(output - input)

  const group = (lines: { code: string | null; amount: number }[], fallback: string): IncomeLine[] => {
    const m = new Map<string, number>()
    for (const l of lines) m.set(l.code ?? '', round2((m.get(l.code ?? '') ?? 0) + l.amount))
    return [...m.entries()]
      .map(([code, amount]) => ({ code: code || null, name: code ? accountName.get(code) ?? code : fallback, amount }))
      .sort((a, b) => b.amount - a.amount)
  }
  const revenue = group(raw.invoices.map((i) => ({ code: i.revenue_coa_code, amount: Number(i.amount_before_vat) })), 'Revenue (no account chosen)')
  const declared = sum(raw.declarations, (d) => d.amount)
  const expenses = group(paid.map((p) => ({ code: p.coa_code, amount: p.before })), 'Spending (no account chosen)')
  if (declared > 0) expenses.push({ code: null, name: 'Declared payments (no receipt)', amount: declared })
  const revenueTotal = sum(revenue, (l) => l.amount)
  const expenseTotal = sum(expenses, (l) => l.amount)

  return {
    period,
    salesVat, purchaseVat, whtPaid, whtReceived,
    vat: { output, input, inputNotClaimable, payable: Math.max(0, diff), credit: Math.max(0, -diff) },
    wht: {
      toRemit: sum(whtPaid, (r) => r.wht),
      missingReceipts: whtPaid.filter((r) => !r.wht_receipt_number).length,
      credits: sum(whtReceived, (r) => r.wht),
    },
    income: {
      revenue, revenueTotal, expenses, expenseTotal,
      net: round2(revenueTotal - expenseTotal),
      cashIn: sum(raw.collections, (c) => c.amount),
      cashOut: round2(sum(paid, (p) => p.net) + declared),
    },
    payroll: (() => {
      const rows: PayrollTaxRow[] = (raw.payroll ?? [])
        .slice().sort((a, b) => a.year - b.year || a.month - b.month)
        .map((r) => ({
          month: `${r.year}-${String(r.month).padStart(2, '0')}`, employees: null,
          gross: Number(r.total_gross), tax: Number(r.total_tax),
          pension_employee: Number(r.total_pension_employee), pension_employer: Number(r.total_pension_employer),
        }))
      return { rows, tax: sum(rows, (r) => r.tax), pension: sum(rows, (r) => r.pension_employee + r.pension_employer) }
    })(),
  }
}

/** Load everything for the period and summarise it. */
export async function buildTaxReport(admin: SupabaseClient, period: Period): Promise<TaxReport> {
  const b = periodBounds(period)
  const [inv, rec, pay, dec, col, acc] = await Promise.all([
    admin.from('sales_invoices')
      .select('invoice_date, invoice_number, description, amount_before_vat, vat_amount, revenue_coa_code, customer:customers(name, tin)')
      .neq('status', 'void').gte('invoice_date', period.from).lt('invoice_date', b.nextDay),
    admin.from('supplier_receipts')
      .select('receipt_date, receipt_number, supplier_name, supplier_tin, amount_before_vat, vat_amount, payment_request:payment_requests(reference)')
      .gte('receipt_date', period.from).lt('receipt_date', b.nextDay),
    admin.from('payment_requests')
      .select('paid_at, reference, amount, vat_amount, amount_before_vat, wht_amount, net_payable, supply_type, wht_receipt_number, coa_code, vendor:vendors(name, tin)')
      .in('status', ['paid', 'posted']).gte('paid_at', b.startIso).lt('paid_at', b.endIso),
    // Declarations linked to a payment request are already in that payment.
    admin.from('payment_declarations')
      .select('amount').eq('status', 'accepted').is('payment_request_id', null)
      .gte('payment_date', period.from).lt('payment_date', b.nextDay),
    admin.from('collections')
      .select('received_date, reference, amount, wht_amount, wht_certificate_number, customer:customers(name, tin)')
      .eq('status', 'active').gte('received_date', period.from).lt('received_date', b.nextDay),
    admin.from('chart_of_accounts').select('code, name'),
  ])
  for (const r of [inv, rec, pay, dec, col, acc]) if (r.error) throw new Error(r.error.message)
  // Payroll is dated by its month; empty before migration 0012.
  const runs = await admin.from('payroll_runs')
    .select('year, month, total_gross, total_tax, total_pension_employee, total_pension_employer')
    .eq('status', 'finalized')
    .gte('year', Number(period.from.slice(0, 4))).lte('year', Number(period.to.slice(0, 4)))
  const inPeriod = (r: { year: number; month: number }) => {
    const ym = `${r.year}-${String(r.month).padStart(2, '0')}`
    return ym >= period.from.slice(0, 7) && ym <= period.to.slice(0, 7)
  }
  return summarise(period, {
    payroll: runs.error ? [] : (runs.data ?? []).filter(inPeriod) as RawData['payroll'],
    invoices: (inv.data ?? []) as unknown as RawData['invoices'],
    receipts: (rec.data ?? []) as unknown as RawData['receipts'],
    payments: (pay.data ?? []) as unknown as RawData['payments'],
    declarations: (dec.data ?? []) as RawData['declarations'],
    collections: (col.data ?? []) as unknown as RawData['collections'],
    accounts: (acc.data ?? []) as RawData['accounts'],
  })
}
