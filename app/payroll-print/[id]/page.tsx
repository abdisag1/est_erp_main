import { notFound, redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth'
import { financeAdminClient } from '@/lib/finance-actions'
import { SALES_ROLES } from '@/lib/finance-sales'
import { loadPayrollSettings } from '@/lib/payroll'
import { payrollTotals, runLabel, pct, runPeriodLabel, payslipNotes, TAX_LAW, type PayrollLine, type PayrollRun, type PayrollSettings } from '@/types/payroll'
import { PrintButton } from './PrintButton'

export const metadata = { title: 'Payroll' }

const money = (n: number) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const plain = (n: number) => {
  const v = Math.round(Number(n) * 100) / 100
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

/**
 * Printable payroll documents, outside the dashboard layout so only the
 * document prints:
 *   ?doc=sheet    the full payroll sheet (income tax and pension; for the tax office)
 *   ?doc=bank     the bank sheet (account numbers and net pay)
 *   default       payslips, one per page (?employee=<id> for one)
 */
export default async function PayrollPrintPage({ params, searchParams }: PageProps<'/payroll-print/[id]'>) {
  const { user, profile } = await getCurrentUser()
  if (!user) redirect('/login')
  if (!profile || profile.status !== 'active' || !SALES_ROLES.includes(profile.role)) redirect('/dashboard')
  const { id } = await params
  const sp = await searchParams
  const doc = sp.doc === 'sheet' || sp.doc === 'bank' ? sp.doc : 'payslips'
  const db = financeAdminClient()
  const { data: run } = await db.from('payroll_runs').select('*, preparer:profiles!payroll_runs_created_by_fkey(name)').eq('id', id).maybeSingle()
  if (!run) notFound()
  let q = db.from('payroll_lines').select('*').eq('run_id', id).order('full_name')
  if (doc === 'payslips' && typeof sp.employee === 'string') q = q.eq('employee_id', sp.employee)
  const [{ data }, settings] = await Promise.all([q, loadPayrollSettings(db)])
  const lines = (data ?? []) as PayrollLine[]
  const r = run as PayrollRun & { preparer: { name: string } | null }

  return (
    <div className="bg-slate-100 min-h-screen print:bg-white text-slate-900">
      <style>{`@media print { @page { size: A4 ${doc === 'payslips' ? 'portrait' : 'landscape'}; margin: 12mm } .page { break-after: page } .page:last-child { break-after: auto } }`}</style>
      <div className="max-w-6xl mx-auto p-4 flex items-center justify-between print:hidden">
        <p className="text-sm text-slate-600">
          {doc === 'sheet' ? 'Payroll sheet' : doc === 'bank' ? 'Bank sheet' : `${lines.length} payslip${lines.length === 1 ? '' : 's'}`} · {runLabel(r)}
          {r.status === 'draft' ? ' · DRAFT' : ''}
        </p>
        <PrintButton />
      </div>
      {doc === 'payslips'
        ? lines.map((l) => <Payslip key={l.id} l={l} r={r} settings={settings} />)
        : <Sheet doc={doc} lines={lines} r={r} settings={settings} />}
    </div>
  )
}

// ── Payroll sheet / bank sheet (like the company's paper sheets) ─────────────
function Sheet({ doc, lines, r, settings }: {
  doc: 'sheet' | 'bank'; lines: PayrollLine[]; r: PayrollRun & { preparer: { name: string } | null }; settings: PayrollSettings
}) {
  const t = payrollTotals(lines)
  const sum = (f: (l: PayrollLine) => number) => lines.reduce((s, l) => s + Number(f(l)), 0)
  const hasOvertime = lines.some((l) => Number(l.overtime) + Number(l.other_taxable) > 0)
  const hasOther = lines.some((l) => Number(l.advance_deduction) + Number(l.other_deduction) > 0)
  const pensionOut = (l: PayrollLine) => Number(l.pension_employee) + (settings.deduct_employer_pension ? Number(l.pension_employer) : 0)
  const totalDeduction = (l: PayrollLine) => Number(l.income_tax) + pensionOut(l) + Number(l.advance_deduction) + Number(l.other_deduction)
  const th = 'border border-slate-800 px-1.5 py-1 font-semibold text-center align-middle'
  const td = 'border border-slate-800 px-1.5 py-0.5'
  const num = `${td} text-right tabular-nums`

  return (
    <section className="page max-w-6xl mx-auto bg-white p-8 shadow-sm print:shadow-none print:p-0 text-[12px]">
      <div className="flex items-start justify-between mb-3">
        <div className="font-bold text-[15px] leading-snug">
          <p>Ever Spark Technologies PLC</p>
          <p>For the Month of {runLabel(r)}</p>
          <p className="font-normal text-[13px]">Period {runPeriodLabel(r)}</p>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/everspark-logo.png" alt="EverSpark Technologies" className="h-10 w-auto" />
      </div>
      {r.status === 'draft' && <p className="text-xs font-semibold text-amber-700 mb-2">DRAFT – not final</p>}

      <table className="w-full border-collapse">
        <thead>
          {doc === 'sheet' ? (
            <>
              <tr>
                <th className={th} rowSpan={2}>No</th>
                <th className={th} rowSpan={2}>Name</th>
                <th className={th} rowSpan={2}>Position</th>
                <th className={th} rowSpan={2}>TIN</th>
                <th className={th} rowSpan={2}>Basic Salary</th>
                <th className={th} rowSpan={2}>Transport</th>
                <th className={th} rowSpan={2}>House &amp; Other All.</th>
                {hasOvertime && <th className={th} rowSpan={2}>Overtime &amp; Other</th>}
                <th className={th} rowSpan={2}>Gross Salary</th>
                <th className={th} rowSpan={2}>Taxed Salary</th>
                <th className={th} colSpan={3 + (hasOther ? 1 : 0)}>Deductions</th>
                <th className={th} rowSpan={2}>Total Pension</th>
                <th className={th} rowSpan={2}>Total Deduction</th>
                <th className={th} rowSpan={2}>Net Pay</th>
                <th className={th} rowSpan={2}>Signature</th>
              </tr>
              <tr>
                <th className={th}>Income Tax</th>
                <th className={th}>Pension {pct(settings.employee_pension_rate)}%</th>
                <th className={th}>Pension {pct(settings.employer_pension_rate)}%</th>
                {hasOther && <th className={th}>Advance &amp; Other</th>}
              </tr>
            </>
          ) : (
            <tr>
              <th className={th}>No</th>
              <th className={th}>Name</th>
              <th className={th}>Account No</th>
              <th className={th}>Basic Salary</th>
              <th className={th}>Transport</th>
              <th className={th}>House &amp; Other All.</th>
              {hasOvertime && <th className={th}>Overtime &amp; Other</th>}
              <th className={th}>Gross Salary</th>
              <th className={th}>Total Deduction</th>
              <th className={th}>Net Pay</th>
              <th className={th}>Signature</th>
            </tr>
          )}
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.id}>
              <td className={`${td} text-center`}>{i + 1}</td>
              <td className={`${td} whitespace-nowrap`}>{l.full_name}</td>
              {doc === 'sheet' ? (
                <>
                  <td className={td}>{l.position ?? ''}</td>
                  <td className={td}>{l.tin ?? ''}</td>
                </>
              ) : (
                <td className={`${td} tabular-nums`}>{l.bank_account ?? ''}</td>
              )}
              <td className={num}>{plain(l.basic_earned)}</td>
              <td className={num}>{plain(l.non_taxable_allowance)}</td>
              <td className={num}>{plain(l.taxable_allowance)}</td>
              {hasOvertime && <td className={num}>{plain(Number(l.overtime) + Number(l.other_taxable))}</td>}
              <td className={num}>{plain(l.gross)}</td>
              {doc === 'sheet' && (
                <>
                  <td className={num}>{plain(l.taxable_income)}</td>
                  <td className={num}>{plain(l.income_tax)}</td>
                  <td className={num}>{plain(l.pension_employee)}</td>
                  <td className={num}>{plain(l.pension_employer)}</td>
                  {hasOther && <td className={num}>{plain(Number(l.advance_deduction) + Number(l.other_deduction))}</td>}
                  <td className={num}>{plain(Number(l.pension_employee) + Number(l.pension_employer))}</td>
                </>
              )}
              <td className={num}>{plain(totalDeduction(l))}</td>
              <td className={`${num} font-semibold`}>{plain(l.net_pay)}</td>
              <td className={`${td} w-24`} />
            </tr>
          ))}
          <tr className="font-bold">
            <td className={td} />
            <td className={`${td} text-center`} colSpan={doc === 'sheet' ? 3 : 2}>Total</td>
            <td className={num}>{plain(sum((l) => l.basic_earned))}</td>
            <td className={num}>{plain(sum((l) => l.non_taxable_allowance))}</td>
            <td className={num}>{plain(sum((l) => l.taxable_allowance))}</td>
            {hasOvertime && <td className={num}>{plain(sum((l) => Number(l.overtime) + Number(l.other_taxable)))}</td>}
            <td className={num}>{plain(t.total_gross)}</td>
            {doc === 'sheet' && (
              <>
                <td className={num}>{plain(sum((l) => l.taxable_income))}</td>
                <td className={num}>{plain(t.total_tax)}</td>
                <td className={num}>{plain(t.total_pension_employee)}</td>
                <td className={num}>{plain(t.total_pension_employer)}</td>
                {hasOther && <td className={num}>{plain(t.total_deductions)}</td>}
                <td className={num}>{plain(t.total_pension_employee + t.total_pension_employer)}</td>
              </>
            )}
            <td className={num}>{plain(sum(totalDeduction))}</td>
            <td className={num}>{plain(t.total_net)}</td>
            <td className={td} />
          </tr>
        </tbody>
      </table>

      <p className="mt-3 text-[11px] text-slate-600">
        Income tax withheld at the monthly rates of the {TAX_LAW.name}, {TAX_LAW.rates}: taxed salary × rate − band deduction.
        Transport allowance is left out of the taxed salary as tax-free. Pension is on the basic salary earned.
      </p>

      <div className="grid grid-cols-3 gap-10 mt-10 text-[13px]">
        {[['Prepared By', r.preparer?.name ?? ''], ['Checked By', ''], ['Issued By', '']].map(([title, name]) => (
          <div key={title} className="space-y-3">
            <p className="font-bold">{title}</p>
            <p>Name <span className="inline-block min-w-40 border-b border-slate-500">{name}</span></p>
            <p>Signature <span className="inline-block min-w-36 border-b border-slate-500">&nbsp;</span></p>
            <p>Date <span className="inline-block min-w-40 border-b border-slate-500">&nbsp;</span></p>
          </div>
        ))}
      </div>
    </section>
  )
}

// ── Payslip ─────────────────────────────────────────────────────────────────
function Payslip({ l, r, settings }: { l: PayrollLine; r: PayrollRun; settings: PayrollSettings }) {
  const employer = settings.deduct_employer_pension ? Number(l.pension_employer) : 0
  return (
    <section className="page max-w-3xl mx-auto bg-white p-8 mb-6 shadow-sm print:shadow-none print:p-0 print:mb-0 text-[13px] text-slate-800">
      <header className="flex items-start justify-between border-b-2 pb-3 mb-4" style={{ borderColor: '#134E4A' }}>
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/everspark-logo.png" alt="EverSpark Technologies" className="h-10 w-auto" />
          <p className="text-xs text-slate-500 mt-1">Ever Spark Technologies PLC</p>
        </div>
        <div className="text-right">
          <p className="text-lg font-bold" style={{ color: '#134E4A' }}>Payslip</p>
          <p className="font-medium">{runLabel(r)}</p>
          <p className="text-xs text-slate-500">{runPeriodLabel(r)}</p>
          {r.status === 'draft' && <p className="text-xs font-semibold text-amber-700">DRAFT – not final</p>}
        </div>
      </header>

      <div className="grid grid-cols-2 gap-x-8 gap-y-1 mb-5">
        <Field k="Employee" v={l.full_name} />
        <Field k="Position" v={l.position} />
        <Field k="TIN" v={l.tin} />
        <Field k="Pension no." v={l.pension_number} />
        <Field k="Bank" v={[l.bank_name, l.bank_account].filter(Boolean).join(' · ') || null} />
        <Field k="Days worked" v={String(l.days_worked)} />
      </div>

      <div className="grid grid-cols-2 gap-8">
        <table className="w-full">
          <thead><tr><th className="text-left text-xs uppercase text-slate-500 pb-1" colSpan={2}>Earnings</th></tr></thead>
          <tbody>
            <Row k={`Basic salary (${money(l.basic_salary)} monthly)`} v={l.basic_earned} />
            <Row k="Transport allowance" v={l.non_taxable_allowance} />
            <Row k="House & other allowance" v={l.taxable_allowance} />
            <Row k="Overtime" v={l.overtime} />
            <Row k="Other taxable pay" v={l.other_taxable} />
            <Row k="Gross pay" v={l.gross} strong />
          </tbody>
        </table>
        <table className="w-full">
          <thead><tr><th className="text-left text-xs uppercase text-slate-500 pb-1" colSpan={2}>Deductions</th></tr></thead>
          <tbody>
            <Row k={`Income tax (on ${money(l.taxable_income)})`} v={l.income_tax} />
            <Row k={`Pension (${pct(settings.employee_pension_rate)}%)`} v={l.pension_employee} />
            {employer > 0 && <Row k={`Pension (${pct(settings.employer_pension_rate)}%)`} v={employer} />}
            <Row k="Salary advance" v={l.advance_deduction} />
            <Row k="Other deductions" v={l.other_deduction} />
            <Row k="Total deductions" v={Number(l.income_tax) + Number(l.pension_employee) + employer + Number(l.advance_deduction) + Number(l.other_deduction)} strong />
          </tbody>
        </table>
      </div>

      <div className="mt-5 flex items-center justify-between rounded-lg px-4 py-3" style={{ background: '#134E4A', color: '#fff' }}>
        <span className="font-semibold">Net pay</span>
        <span className="text-lg font-bold tabular-nums">ETB {money(l.net_pay)}</span>
      </div>
      {!settings.deduct_employer_pension && Number(l.pension_employer) > 0 && (
        <p className="text-xs text-slate-500 mt-2">Employer pension contribution (paid by the company): ETB {money(l.pension_employer)}</p>
      )}

      <div className="mt-5">
        <p className="text-xs uppercase text-slate-500 mb-1">How this was worked out</p>
        <ul className="text-xs text-slate-600 list-disc pl-4 space-y-0.5">
          {payslipNotes(l, settings).map((n) => <li key={n}>{n}</li>)}
        </ul>
      </div>

      <div className="grid grid-cols-2 gap-8 mt-12 text-xs text-slate-500">
        <p className="border-t border-slate-300 pt-1">Prepared by</p>
        <p className="border-t border-slate-300 pt-1">Received by (employee signature)</p>
      </div>
    </section>
  )
}

function Field({ k, v }: { k: string; v: string | null }) {
  return <p><span className="text-slate-500">{k}: </span><span className="font-medium">{v || '—'}</span></p>
}
function Row({ k, v, strong }: { k: string; v: number; strong?: boolean }) {
  if (!strong && !Number(v)) return null
  return (
    <tr className={strong ? 'border-t border-slate-300 font-semibold' : ''}>
      <td className="py-1">{k}</td>
      <td className="py-1 text-right tabular-nums">{money(v)}</td>
    </tr>
  )
}
