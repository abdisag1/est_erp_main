import { notFound, redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth'
import { financeAdminClient } from '@/lib/finance-actions'
import { SALES_ROLES } from '@/lib/finance-sales'
import { runLabel, type PayrollLine, type PayrollRun } from '@/types/payroll'
import { PrintButton } from './PrintButton'

export const metadata = { title: 'Payslips' }

const money = (n: number) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Printable payslips for one payroll run, one per page. Outside the dashboard
// layout so only the slips print.
export default async function PayslipsPage({ params, searchParams }: PageProps<'/payroll-print/[id]'>) {
  const { user, profile } = await getCurrentUser()
  if (!user) redirect('/login')
  if (!profile || profile.status !== 'active' || !SALES_ROLES.includes(profile.role)) redirect('/dashboard')
  const { id } = await params
  const only = (await searchParams).employee
  const db = financeAdminClient()
  const { data: run } = await db.from('payroll_runs').select('*').eq('id', id).maybeSingle()
  if (!run) notFound()
  let q = db.from('payroll_lines').select('*').eq('run_id', id).order('full_name')
  if (typeof only === 'string') q = q.eq('employee_id', only)
  const { data } = await q
  const lines = (data ?? []) as PayrollLine[]
  const r = run as PayrollRun
  const label = runLabel(r)

  return (
    <div className="bg-slate-100 min-h-screen print:bg-white">
      <style>{`@media print { @page { size: A4; margin: 14mm } .slip { break-after: page } .slip:last-child { break-after: auto } }`}</style>
      <div className="max-w-3xl mx-auto p-4 flex items-center justify-between print:hidden">
        <p className="text-sm text-slate-600">{lines.length} payslip{lines.length === 1 ? '' : 's'} · {label}{r.status === 'draft' ? ' · DRAFT' : ''}</p>
        <PrintButton />
      </div>
      {lines.map((l) => (
        <section key={l.id} className="slip max-w-3xl mx-auto bg-white p-8 mb-6 shadow-sm print:shadow-none print:p-0 print:mb-0 text-[13px] text-slate-800">
          <header className="flex items-start justify-between border-b-2 pb-3 mb-4" style={{ borderColor: '#134E4A' }}>
            <div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/everspark-logo.png" alt="EverSpark Technologies" className="h-10 w-auto" />
              <p className="text-xs text-slate-500 mt-1">Ever Spark Technologies PLC</p>
            </div>
            <div className="text-right">
              <p className="text-lg font-bold" style={{ color: '#134E4A' }}>Payslip</p>
              <p className="font-medium">{label}</p>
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
                <Row k="Taxable allowance" v={l.taxable_allowance} />
                <Row k="Tax-free allowance" v={l.non_taxable_allowance} />
                <Row k="Overtime" v={l.overtime} />
                <Row k="Other taxable pay" v={l.other_taxable} />
                <Row k="Gross pay" v={l.gross} strong />
              </tbody>
            </table>
            <table className="w-full">
              <thead><tr><th className="text-left text-xs uppercase text-slate-500 pb-1" colSpan={2}>Deductions</th></tr></thead>
              <tbody>
                <Row k={`Income tax (on ${money(l.taxable_income)})`} v={l.income_tax} />
                <Row k="Pension (7%)" v={l.pension_employee} />
                <Row k="Salary advance" v={l.advance_deduction} />
                <Row k="Other deductions" v={l.other_deduction} />
                <Row k="Total deductions" v={Number(l.income_tax) + Number(l.pension_employee) + Number(l.advance_deduction) + Number(l.other_deduction)} strong />
              </tbody>
            </table>
          </div>

          <div className="mt-5 flex items-center justify-between rounded-lg px-4 py-3" style={{ background: '#134E4A', color: '#fff' }}>
            <span className="font-semibold">Net pay</span>
            <span className="text-lg font-bold tabular-nums">ETB {money(l.net_pay)}</span>
          </div>
          {Number(l.pension_employer) > 0 && (
            <p className="text-xs text-slate-500 mt-2">Employer pension contribution (11%, paid by the company): ETB {money(l.pension_employer)}</p>
          )}

          <div className="grid grid-cols-2 gap-8 mt-12 text-xs text-slate-500">
            <p className="border-t border-slate-300 pt-1">Prepared by</p>
            <p className="border-t border-slate-300 pt-1">Received by (employee signature)</p>
          </div>
        </section>
      ))}
    </div>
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
