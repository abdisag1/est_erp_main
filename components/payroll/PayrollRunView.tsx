'use client'

import { Fragment, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Download, Printer, UserPlus, CheckCircle2, Ban, Trash2, AlertTriangle, MessageSquareText, Scale } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { formatMoney } from '@/components/finance/shared'
import { RUN_STATUS } from '@/components/payroll/PayrollModule'
import { PAYMENT_STATUS_LABELS, type PaymentStatus } from '@/types/finance'
import {
  payrollTotals, runLabel, pct, payslipNotes, bracketsMatchProclamation, taxBand, FIELD_NOTES, TAX_LAW, PROCLAMATION_BRACKETS,
  type PayrollLine, type PayrollRun, type PayrollSettings,
} from '@/types/payroll'

type Cell = string | number | null | undefined
function csvCell(v: Cell): string {
  if (v == null) return ''
  let s = String(v)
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

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const d = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(d?.error ?? 'Something went wrong')
  return d
}

const money = (n: number) => formatMoney(Number(n)).replace(' ETB', '')
const EDITABLE = [
  { key: 'days_worked', label: 'Days' },
  { key: 'non_taxable_allowance', label: 'Transport' },
  { key: 'taxable_allowance', label: 'House & other' },
  { key: 'overtime', label: 'Overtime' },
  { key: 'other_taxable', label: 'Other taxable' },
  { key: 'advance_deduction', label: 'Advance' },
  { key: 'other_deduction', label: 'Other deduct.' },
] as const

export function PayrollRunView({ run, initialLines, settings, requests }: {
  run: PayrollRun
  initialLines: PayrollLine[]
  settings: PayrollSettings
  requests: { id: string; reference: string; status: string; amount: number; purpose: string }[]
}) {
  const router = useRouter()
  const [lines, setLines] = useState(initialLines)
  const [busy, setBusy] = useState(false)
  const draft = run.status === 'draft'
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const lawOk = bracketsMatchProclamation(settings.tax_brackets)
  const totals = payrollTotals(lines)
  const tag = `${run.year}-${String(run.month).padStart(2, '0')}`

  async function act(action: 'finalize' | 'void' | 'add_missing') {
    let reason: string | null = null
    if (action === 'finalize' && !confirm(`Finalise ${runLabel(run)}? The figures are frozen and three payment requests are raised (net salaries, income tax, pension).`)) return
    if (action === 'void') {
      reason = prompt(run.status === 'finalized' ? 'Why void it? Its unpaid payment requests will be cancelled.' : 'Why void this draft?')
      if (reason === null) return
    }
    setBusy(true)
    try {
      const r = await send(`/api/payroll/runs/${run.id}`, 'PATCH', { action, reason })
      if (action === 'add_missing') toast.success(r.added ? `Added ${r.added} employee${r.added === 1 ? '' : 's'}` : 'Everyone is already included')
      else toast.success(action === 'finalize' ? 'Payroll finalised: the payment requests are on the Finance page' : 'Payroll voided')
      if (action === 'add_missing') location.reload()
      else router.refresh()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not do that') } finally { setBusy(false) }
  }

  async function saveCell(line: PayrollLine, key: string, value: string) {
    if (String(line[key as keyof PayrollLine]) === value) return
    try {
      const updated = await send(`/api/payroll/lines/${line.id}`, 'PATCH', { [key]: value })
      setLines((ls) => ls.map((l) => (l.id === line.id ? updated : l)))
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not save') }
  }

  async function remove(line: PayrollLine) {
    if (!confirm(`Remove ${line.full_name} from this payroll?`)) return
    try {
      await send(`/api/payroll/lines/${line.id}`, 'DELETE')
      setLines((ls) => ls.filter((l) => l.id !== line.id))
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not remove') }
  }

  const noBank = lines.filter((l) => Number(l.net_pay) > 0 && !l.bank_account)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('px-2.5 py-1 rounded-full text-xs font-medium', RUN_STATUS[run.status].cls)}>{RUN_STATUS[run.status].label}</span>
        {run.void_reason && <span className="text-xs text-slate-500">({run.void_reason})</span>}
        <div className="flex-1" />
        {draft && <Button size="sm" variant="outline" onClick={() => act('add_missing')} disabled={busy}><UserPlus className="w-3.5 h-3.5 mr-1" /> Add missing employees</Button>}
        <Button size="sm" variant="outline" onClick={() => downloadCsv(`payroll-register_${tag}.csv`,
          ['Employee', 'Position', 'TIN', 'Pension no.', 'Basic salary', 'Days', 'Basic earned', 'Taxable allowance', 'Tax-free allowance', 'Overtime', 'Other taxable', 'Gross', 'Taxable income', 'Income tax', 'Pension 7%', 'Pension 11% (employer)', 'Advance', 'Other deductions', 'Net pay'],
          lines.map((l) => [l.full_name, l.position, l.tin, l.pension_number, l.basic_salary, l.days_worked, l.basic_earned, l.taxable_allowance, l.non_taxable_allowance, l.overtime, l.other_taxable, l.gross, l.taxable_income, l.income_tax, l.pension_employee, l.pension_employer, l.advance_deduction, l.other_deduction, l.net_pay]))}>
          <Download className="w-3.5 h-3.5 mr-1" /> Register CSV
        </Button>
        <Button size="sm" variant="outline" onClick={() => downloadCsv(`salary-transfers_${tag}.csv`,
          ['Employee', 'Bank', 'Account number', 'Net pay'],
          lines.filter((l) => Number(l.net_pay) > 0).map((l) => [l.full_name, l.bank_name, l.bank_account, l.net_pay]))}>
          <Download className="w-3.5 h-3.5 mr-1" /> Bank transfer list
        </Button>
        {[['sheet', 'Payroll sheet (tax)'], ['bank', 'Bank sheet'], ['', 'Payslips']].map(([doc, label]) => (
          <a key={label} href={`/payroll-print/${run.id}${doc ? `?doc=${doc}` : ''}`} target="_blank" rel="noreferrer"
            className="inline-flex items-center px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-700">
            <Printer className="w-3.5 h-3.5 mr-1" /> {label}
          </a>
        ))}
        {draft && <Button size="sm" onClick={() => act('finalize')} disabled={busy || !lines.length}><CheckCircle2 className="w-3.5 h-3.5 mr-1" /> Finalise</Button>}
        {run.status !== 'void' && <Button size="sm" variant="ghost" onClick={() => act('void')} disabled={busy}><Ban className="w-3.5 h-3.5 mr-1" /> Void</Button>}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Tile label="Gross pay" value={totals.total_gross} />
        <Tile label="Income tax" value={totals.total_tax} hint="To the tax office" />
        <Tile label="Pension" value={totals.total_pension_employee + totals.total_pension_employer}
          hint={`${money(totals.total_pension_employee)} (7%) + ${money(totals.total_pension_employer)} (11%)`} />
        <Tile label="Net pay" value={totals.total_net} hint={`${lines.length} employees`} strong />
        <Tile label="Cost to the company" value={totals.total_gross + (settings.deduct_employer_pension ? 0 : totals.total_pension_employer)}
          hint={settings.deduct_employer_pension ? 'Gross (both pension shares come out of pay)' : 'Gross + employer pension'} />
      </div>

      {!lawOk && (
        <p className="flex items-center gap-1.5 text-xs text-red-700 bg-red-50 rounded-lg px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          The income tax brackets in the payroll settings are not the {TAX_LAW.name} {TAX_LAW.rates} rates. Fix payroll_settings before finalising.
        </p>
      )}

      {noBank.length > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> No bank account for {noBank.map((l) => l.full_name).join(', ')}: add it on the employee (Employees tab).
        </p>
      )}

      {requests.length > 0 && (
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <h3 className="text-sm font-semibold mb-2" style={{ color: 'var(--text-primary)' }}>Payment requests</h3>
          <ul className="text-sm divide-y divide-slate-100">
            {requests.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-1.5">
                <span className="min-w-0"><b>{r.reference}</b> <span className="text-slate-500">{r.purpose}</span></span>
                <span className="flex items-center gap-3 shrink-0">
                  <span className="tabular-nums">{money(r.amount)}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100">{PAYMENT_STATUS_LABELS[r.status as PaymentStatus] ?? r.status}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-slate-500 mt-2">Approve and mark them paid on the Finance page, like any other payment.</p>
        </div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-slate-500 text-left border-b border-slate-100">
                <th className="px-3 py-2 font-medium sticky left-0 bg-white">Employee</th>
                <th className="px-3 py-2 font-medium text-right">Basic</th>
                {EDITABLE.map((c) => (
                  <th key={c.key} title={FIELD_NOTES[c.key]} className="px-2 py-2 font-medium text-right whitespace-nowrap cursor-help underline decoration-dotted decoration-slate-300 underline-offset-2">{c.label}</th>
                ))}
                <th className="px-3 py-2 font-medium text-right">Gross</th>
                <th className="px-3 py-2 font-medium text-right">Tax</th>
                <th className="px-3 py-2 font-medium text-right">Pension 7%</th>
                <th className="px-3 py-2 font-medium text-right">Pension 11%</th>
                <th className="px-3 py-2 font-medium text-right">Net pay</th>
                {draft && <th />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lines.map((l) => (
                <Fragment key={l.id}>
                <tr>
                  <td className="px-3 py-1.5 sticky left-0 bg-white">
                    <span className="block font-medium whitespace-nowrap">{l.full_name}</span>
                    <span className="block text-xs text-slate-400">
                      {l.position ? `${l.position} · ` : ''}
                      <a href={`/payroll-print/${run.id}?employee=${l.employee_id}`} target="_blank" rel="noreferrer" className="hover:underline">payslip</a>
                      {' · '}
                      <button type="button" onClick={() => setOpen((o) => ({ ...o, [l.id]: !o[l.id] }))} className="inline-flex items-center gap-0.5 hover:underline">
                        <MessageSquareText className="w-3 h-3" /> {open[l.id] ? 'hide' : 'how'}
                      </button>
                    </span>
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{money(l.basic_salary)}</td>
                  {EDITABLE.map((c) => (
                    <td key={c.key} className="px-1 py-1 text-right">
                      {draft ? (
                        <input key={`${l.id}-${c.key}-${l[c.key]}`} defaultValue={String(l[c.key])} inputMode="decimal"
                          onBlur={(e) => saveCell(l, c.key, e.target.value.trim() || '0')}
                          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                          className={cn('w-20 px-1.5 py-1 text-right text-sm border border-slate-200 rounded-md tabular-nums', c.key === 'days_worked' && 'w-14')} />
                      ) : (
                        <span className="px-1 tabular-nums">{c.key === 'days_worked' ? l.days_worked : money(Number(l[c.key]))}</span>
                      )}
                    </td>
                  ))}
                  <td className="px-3 py-1.5 text-right tabular-nums">{money(l.gross)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums" title={`${TAX_LAW.short} ${TAX_LAW.rates}: band ${taxBand(Number(l.taxable_income), settings.tax_brackets).label}`}>{money(l.income_tax)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{money(l.pension_employee)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{money(l.pension_employer)}</td>
                  <td className={cn('px-3 py-1.5 text-right tabular-nums font-semibold', Number(l.net_pay) < 0 && 'text-red-600')}>{money(l.net_pay)}</td>
                  {draft && (
                    <td className="px-1"><button onClick={() => remove(l)} className="p-1.5 text-slate-300 hover:text-red-600" title="Remove from this payroll"><Trash2 className="w-4 h-4" /></button></td>
                  )}
                </tr>
                {open[l.id] && (
                  <tr className="bg-slate-50">
                    <td colSpan={EDITABLE.length + 7 + (draft ? 1 : 0)} className="px-3 py-2">
                      <ul className="text-xs text-slate-600 space-y-0.5 list-disc pl-4">
                        {payslipNotes(l, settings).map((n) => <li key={n}>{n}</li>)}
                      </ul>
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-200 font-semibold">
                <td className="px-3 py-2 sticky left-0 bg-white">Total</td>
                <td colSpan={EDITABLE.length + 1} />
                <td className="px-3 py-2 text-right tabular-nums">{money(totals.total_gross)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(totals.total_tax)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(totals.total_pension_employee)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(totals.total_pension_employer)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(totals.total_net)}</td>
                {draft && <td />}
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
      <div className="bg-white rounded-xl border border-slate-200 p-4 text-xs text-slate-600 space-y-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          <Scale className="w-4 h-4" /> How the amounts follow the law
        </h3>
        <p>
          Income tax: {TAX_LAW.name}, {TAX_LAW.rates}, for employment income from 8 July 2025 (Hamle 1, 2017 E.C.).
          Tax = taxed salary × rate − deduction for its band:
        </p>
        <table className="tabular-nums">
          <tbody>
            {PROCLAMATION_BRACKETS.map((b, i) => {
              const from = i === 0 ? 0 : (PROCLAMATION_BRACKETS[i - 1].upto ?? 0) + 1
              return (
                <tr key={i}>
                  <td className="pr-4">{b.upto == null ? `Over ${money(from - 1).replace('.00', '')}` : `${money(from).replace('.00', '')} – ${money(b.upto).replace('.00', '')}`}</td>
                  <td className="pr-4 text-right">{Math.round(b.rate * 100)}%</td>
                  <td className="text-right">− {money(b.deduct)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <ul className="list-disc pl-4 space-y-0.5">
          {EDITABLE.map((c) => <li key={c.key}><b>{c.label}:</b> {FIELD_NOTES[c.key]}</li>)}
          <li>
            <b>Pension:</b> {pct(settings.employee_pension_rate)}% and {pct(settings.employer_pension_rate)}% on the basic salary earned (allowances excluded).
            {settings.deduct_employer_pension ? ' Both are deducted from pay (company practice; by the pension law the 11% is a company cost).' : ' The 11% is paid by the company.'}
          </li>
          <li><b>Paying:</b> salaries over {money(TAX_LAW.cashLimitAmount)} must go by bank transfer or cheque, not cash ({TAX_LAW.short} {TAX_LAW.cashLimit}).</li>
        </ul>
        <p className="text-slate-400">Click <b>how</b> beside a name to see each employee&apos;s amounts worked out.</p>
      </div>
    </div>
  )
}

function Tile({ label, value, hint, strong }: { label: string; value: number; hint?: string; strong?: boolean }) {
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={cn('text-lg font-bold mt-1 tabular-nums', strong && 'text-green-700')} style={strong ? undefined : { color: 'var(--text-primary)' }}>{formatMoney(value)}</p>
      {hint && <p className="text-xs text-slate-400 mt-0.5 truncate">{hint}</p>}
    </div>
  )
}
