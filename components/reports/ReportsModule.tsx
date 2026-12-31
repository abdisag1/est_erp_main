'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Download, AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatMoney } from '@/components/finance/shared'
import type { Period, TaxReport } from '@/lib/finance-reports'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function monthPeriod(ym: string): Period {
  const [y, m] = ym.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` }
}

function periodLabel(p: Period): string {
  const [fy, fm] = p.from.split('-').map(Number)
  const [ty, tm, td] = p.to.split('-').map(Number)
  const monthEnd = new Date(Date.UTC(ty, tm, 0)).getUTCDate()
  if (p.from.endsWith('-01') && fy === ty && fm === tm && td === monthEnd) return `${MONTHS[fm - 1]} ${fy}`
  return `${p.from} to ${p.to}`
}

// ── CSV (Excel-friendly: UTF-8 with BOM, quoted) ────────────────────────────
type Cell = string | number | null | undefined
function csvCell(v: Cell): string {
  if (v == null) return ''
  let s = String(v)
  // Neutralise spreadsheet formulas in text cells.
  if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
function downloadCsv(name: string, header: string[], rows: Cell[][]) {
  const text = '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  URL.revokeObjectURL(url)
}

export function ReportsModule({ initialPeriod, initial }: { initialPeriod: Period; initial: TaxReport | null }) {
  const [period, setPeriod] = useState(initialPeriod)
  const [report, setReport] = useState<TaxReport | null>(initial)
  const [busy, setBusy] = useState(false)

  async function load(p: Period) {
    setPeriod(p)
    setBusy(true)
    try {
      const res = await fetch(`/api/finance/reports?from=${p.from}&to=${p.to}`)
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error ?? 'Could not load the report')
      setReport(d as TaxReport)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load the report')
    } finally {
      setBusy(false)
    }
  }

  const ym = period.from.slice(0, 7)
  const isMonth = !periodLabel(period).includes(' to ')
  const fileTag = isMonth ? ym : `${period.from}_${period.to}`

  return (
    <div className="space-y-5">
      {/* Period */}
      <div className="flex flex-wrap items-center gap-2">
        <input type="month" value={ym} max={new Date().toISOString().slice(0, 7)}
          onChange={(e) => e.target.value && load(monthPeriod(e.target.value))}
          className="px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white" />
        <button onClick={() => {
          const y = ym.slice(0, 4)
          const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10)
          load({ from: `${y}-01-01`, to: today.startsWith(y) ? today : `${y}-12-31` })
        }} className="px-3 py-1.5 text-xs font-medium border border-slate-200 bg-white rounded-lg hover:bg-slate-50">
          Year to date
        </button>
        <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{periodLabel(period)}</span>
        {busy && <span className="text-xs text-slate-400">Loading…</span>}
      </div>

      {!report ? (
        <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500">
          Could not load the report. <button className="text-blue-600 hover:underline" onClick={() => load(period)}>Try again</button>
        </div>
      ) : (
        <div className={cn('space-y-5 transition-opacity', busy && 'opacity-60')}>
          {/* Summary tiles */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tile label={report.vat.payable > 0 ? 'VAT payable' : 'VAT credit'} value={formatMoney(report.vat.payable || report.vat.credit)}
              hint={`Output ${formatMoney(report.vat.output)} − input ${formatMoney(report.vat.input)}`} tone={report.vat.payable > 0 ? 'amber' : 'green'} />
            <Tile label="Withholding to remit" value={formatMoney(report.wht.toRemit)}
              hint={report.wht.missingReceipts ? `${report.wht.missingReceipts} without a receipt no.` : 'Deducted from suppliers'} tone="amber" />
            <Tile label="Withholding credits" value={formatMoney(report.wht.credits)} hint="Deducted by customers" tone="green" />
            <Tile label="Net (before tax)" value={formatMoney(report.income.net)}
              hint={`Revenue ${formatMoney(report.income.revenueTotal)}`} tone={report.income.net >= 0 ? 'green' : 'red'} />
          </div>

          {/* VAT summary */}
          <Section title="VAT summary" note="Monthly VAT return figures. Input VAT counts only receipts that show the supplier's TIN.">
            <dl className="divide-y divide-slate-100 text-sm">
              <Line label="Output VAT (sales invoices)" value={report.vat.output} />
              <Line label="Input VAT (supplier receipts with TIN)" value={-report.vat.input} />
              {report.vat.inputNotClaimable > 0 && (
                <Line label="Input VAT on receipts without a TIN (not counted)" value={report.vat.inputNotClaimable} muted />
              )}
              <Line label={report.vat.payable > 0 ? 'VAT payable' : 'VAT credit to carry forward'} value={report.vat.payable || report.vat.credit} strong />
            </dl>
          </Section>

          {/* Sales VAT register */}
          <Section title={`Sales VAT register (${report.salesVat.length})`}
            onCsv={() => downloadCsv(`sales-vat-register_${fileTag}.csv`,
              ['Date', 'Invoice no.', 'Customer', 'Customer TIN', 'Description', 'Before VAT', 'VAT', 'Total'],
              report.salesVat.map((r) => [r.date, r.invoice_number, r.customer, r.customer_tin, r.description, r.before_vat, r.vat, r.total]))}>
            <Table head={['Date', 'Invoice', 'Customer', 'TIN', 'Before VAT', 'VAT', 'Total']} empty="No invoices recorded in this period."
              rows={report.salesVat.map((r) => [r.date, r.invoice_number, r.customer, r.customer_tin ?? '—', money(r.before_vat), money(r.vat), money(r.total)])}
              foot={['Total', '', '', '', money(sumOf(report.salesVat, 'before_vat')), money(report.vat.output), money(sumOf(report.salesVat, 'total'))]} />
          </Section>

          {/* Purchase VAT register */}
          <Section title={`Purchase VAT register (${report.purchaseVat.length})`}
            onCsv={() => downloadCsv(`purchase-vat-register_${fileTag}.csv`,
              ['Date', 'Receipt no.', 'Supplier', 'Supplier TIN', 'Payment ref', 'Before VAT', 'VAT', 'Total', 'VAT claimable'],
              report.purchaseVat.map((r) => [r.date, r.receipt_number, r.supplier, r.supplier_tin, r.payment_ref, r.before_vat, r.vat, r.total, r.claimable ? 'Yes' : 'No – no TIN']))}>
            <Table head={['Date', 'Receipt', 'Supplier', 'TIN', 'Before VAT', 'VAT', 'Total']} empty="No supplier receipts in this period."
              rows={report.purchaseVat.map((r) => [r.date, r.receipt_number, r.supplier,
                r.claimable ? r.supplier_tin! : <Flag key="t">No TIN</Flag>, money(r.before_vat), money(r.vat), money(r.total)])}
              foot={['Total', '', '', '', money(sumOf(report.purchaseVat, 'before_vat')), money(sumOf(report.purchaseVat, 'vat')), money(sumOf(report.purchaseVat, 'total'))]} />
          </Section>

          {/* Withholding we deducted */}
          <Section title={`Withholding deducted from suppliers (${report.whtPaid.length})`}
            note="Pay this to the tax office with the monthly withholding return."
            onCsv={() => downloadCsv(`withholding-deducted_${fileTag}.csv`,
              ['Date paid', 'Payment ref', 'Supplier', 'Supplier TIN', 'Goods / service', 'Amount before VAT', 'Withholding', 'Withholding receipt no.'],
              report.whtPaid.map((r) => [r.date, r.payment_ref, r.supplier, r.supplier_tin, r.supply_type, r.base, r.wht, r.wht_receipt_number]))}>
            <Table head={['Date paid', 'Payment', 'Supplier', 'TIN', 'Base', 'Withheld', 'Receipt no.']} empty="No withholding deducted in this period."
              rows={report.whtPaid.map((r) => [r.date, r.payment_ref ?? '', r.supplier, r.supplier_tin ?? '—', money(r.base), money(r.wht),
                r.wht_receipt_number ?? <Flag key="r">Missing</Flag>])}
              foot={['Total', '', '', '', money(sumOf(report.whtPaid, 'base')), money(report.wht.toRemit), '']} />
          </Section>

          {/* Withholding deducted from us */}
          <Section title={`Withholding deducted by customers (${report.whtReceived.length})`}
            note="Tax credits: keep each withholding certificate."
            onCsv={() => downloadCsv(`withholding-credits_${fileTag}.csv`,
              ['Date received', 'Collection ref', 'Customer', 'Customer TIN', 'Certificate no.', 'Cash received', 'Withheld'],
              report.whtReceived.map((r) => [r.date, r.collection_ref, r.customer, r.customer_tin, r.certificate_number, r.received, r.wht]))}>
            <Table head={['Date', 'Collection', 'Customer', 'TIN', 'Certificate', 'Received', 'Withheld']} empty="No withholding certificates in this period."
              rows={report.whtReceived.map((r) => [r.date, r.collection_ref ?? '', r.customer, r.customer_tin ?? '—', r.certificate_number ?? '—', money(r.received), money(r.wht)])}
              foot={['Total', '', '', '', '', money(sumOf(report.whtReceived, 'received')), money(report.wht.credits)]} />
          </Section>

          {/* Payroll taxes */}
          {(report.payroll?.rows.length ?? 0) > 0 && (
            <Section title="Payroll: income tax and pension to remit"
              note="From the finalised payroll of each month. Pay the income tax to the tax office and the pension (7% + 11%) to the pension agency by the end of the following month."
              onCsv={() => downloadCsv(`payroll-taxes_${fileTag}.csv`,
                ['Month', 'Gross pay', 'Income tax', 'Pension employee 7%', 'Pension employer 11%', 'Pension total'],
                report.payroll.rows.map((r) => [r.month, r.gross, r.tax, r.pension_employee, r.pension_employer, Math.round((r.pension_employee + r.pension_employer) * 100) / 100]))}>
              <Table head={['Month', 'Gross pay', 'Income tax', 'Pension 7%', 'Pension 11%', 'Pension total']} empty="No finalised payroll."
                rows={report.payroll.rows.map((r) => [r.month, money(r.gross), money(r.tax), money(r.pension_employee), money(r.pension_employer), money(r.pension_employee + r.pension_employer)])}
                foot={['Total', money(sumOf(report.payroll.rows, 'gross')), money(report.payroll.tax), money(sumOf(report.payroll.rows, 'pension_employee')), money(sumOf(report.payroll.rows, 'pension_employer')), money(report.payroll.pension)]} />
            </Section>
          )}

          {/* Income summary */}
          <Section title="Income summary"
            note="Revenue by invoice date and spending by payment date, both before VAT. Not a full profit and loss: no depreciation, accruals or stock."
            onCsv={() => downloadCsv(`income-summary_${fileTag}.csv`, ['Section', 'Account code', 'Account', 'Amount'], [
              ...report.income.revenue.map((l) => ['Revenue', l.code, l.name, l.amount]),
              ['Revenue', '', 'Total revenue', report.income.revenueTotal],
              ...report.income.expenses.map((l) => ['Spending', l.code, l.name, l.amount]),
              ['Spending', '', 'Total spending', report.income.expenseTotal],
              ['Result', '', 'Net (before tax)', report.income.net],
              ['Cash', '', 'Collected (cash/bank in)', report.income.cashIn],
              ['Cash', '', 'Paid out (net of withholding)', report.income.cashOut],
            ])}>
            <div className="grid md:grid-cols-2 gap-6">
              <div>
                <h4 className="text-xs font-semibold text-slate-500 uppercase mb-1">Revenue</h4>
                <dl className="divide-y divide-slate-100 text-sm">
                  {report.income.revenue.length === 0 && <p className="text-xs text-slate-400 py-2">None</p>}
                  {report.income.revenue.map((l) => <Line key={l.name} label={l.name} value={l.amount} />)}
                  <Line label="Total revenue" value={report.income.revenueTotal} strong />
                </dl>
              </div>
              <div>
                <h4 className="text-xs font-semibold text-slate-500 uppercase mb-1">Spending</h4>
                <dl className="divide-y divide-slate-100 text-sm">
                  {report.income.expenses.length === 0 && <p className="text-xs text-slate-400 py-2">None</p>}
                  {report.income.expenses.map((l) => <Line key={l.name} label={l.name} value={l.amount} />)}
                  <Line label="Total spending" value={report.income.expenseTotal} strong />
                </dl>
              </div>
            </div>
            <dl className="mt-4 pt-3 border-t border-slate-200 text-sm divide-y divide-slate-100">
              <Line label="Net (before tax)" value={report.income.net} strong />
              <Line label="Cash collected from customers" value={report.income.cashIn} muted />
              <Line label="Cash paid out (net of withholding)" value={report.income.cashOut} muted />
            </dl>
          </Section>
        </div>
      )}
    </div>
  )
}

// ── Pieces ──────────────────────────────────────────────────────────────────
const money = (n: number) => formatMoney(n).replace(' ETB', '')
function sumOf<T>(rows: T[], key: keyof T): number {
  return Math.round(rows.reduce((s, r) => s + Number(r[key] ?? 0), 0) * 100) / 100
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint: string; tone: 'amber' | 'green' | 'red' }) {
  const color = { amber: 'text-amber-700', green: 'text-green-700', red: 'text-red-600' }[tone]
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={cn('text-lg lg:text-xl font-bold mt-1', color)}>{value}</p>
      <p className="text-xs text-slate-400 mt-0.5 truncate">{hint}</p>
    </div>
  )
}

function Section({ title, note, onCsv, children }: { title: string; note?: string; onCsv?: () => void; children: React.ReactNode }) {
  return (
    <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-slate-100">
        <div>
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{title}</h3>
          {note && <p className="text-xs text-slate-500 mt-0.5">{note}</p>}
        </div>
        {onCsv && (
          <button onClick={onCsv} className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50 shrink-0">
            <Download className="w-3.5 h-3.5" /> CSV
          </button>
        )}
      </div>
      <div className="px-4 py-3">{children}</div>
    </section>
  )
}

function Table({ head, rows, foot, empty }: { head: string[]; rows: React.ReactNode[][]; foot: React.ReactNode[]; empty: string }) {
  if (!rows.length) return <p className="text-xs text-slate-400 py-2">{empty}</p>
  const numeric = (i: number) => /^(Before VAT|VAT|Total|Base|Withheld|Received|Gross pay|Income tax|Pension.*)$/.test(head[i] ?? '')
  return (
    <div className="overflow-x-auto -mx-4">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-slate-500 text-left">
            {head.map((h, i) => <th key={h} className={cn('px-4 py-1.5 font-medium whitespace-nowrap', numeric(i) && 'text-right')}>{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => <td key={j} className={cn('px-4 py-1.5 whitespace-nowrap', numeric(j) && 'text-right tabular-nums')}>{c}</td>)}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200 font-semibold">
            {foot.map((c, j) => <td key={j} className={cn('px-4 py-2 whitespace-nowrap', numeric(j) && 'text-right tabular-nums')}>{c}</td>)}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

function Line({ label, value, strong, muted }: { label: string; value: number; strong?: boolean; muted?: boolean }) {
  return (
    <div className={cn('flex justify-between gap-4 py-1.5', strong && 'font-semibold', muted && 'text-slate-500')}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{formatMoney(value)}</dd>
    </div>
  )
}

function Flag({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
      <AlertTriangle className="w-3 h-3" /> {children}
    </span>
  )
}
