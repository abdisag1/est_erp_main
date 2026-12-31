import { notFound, redirect } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { Header } from '@/components/layout/Header'
import { PayrollRunView } from '@/components/payroll/PayrollRunView'
import { getCurrentUser } from '@/lib/auth'
import { financeAdminClient } from '@/lib/finance-actions'
import { SALES_ROLES } from '@/lib/finance-sales'
import { loadPayrollSettings } from '@/lib/payroll'
import { runLabel, type PayrollLine, type PayrollRun } from '@/types/payroll'

export default async function PayrollRunPage({ params }: PageProps<'/dashboard/payroll/[id]'>) {
  const { user, profile } = await getCurrentUser()
  if (!user) return null
  if (!profile || !SALES_ROLES.includes(profile.role)) redirect('/dashboard')
  const { id } = await params

  const db = financeAdminClient()
  const { data: run } = await db.from('payroll_runs').select('*').eq('id', id).maybeSingle()
  if (!run) notFound()
  const [lines, settings] = await Promise.all([
    db.from('payroll_lines').select('*').eq('run_id', id).order('full_name'),
    loadPayrollSettings(db),
  ])
  const ids = [run.net_request_id, run.tax_request_id, run.pension_request_id].filter(Boolean) as string[]
  const { data: requests } = ids.length
    ? await db.from('payment_requests').select('id, reference, status, amount, purpose').in('id', ids)
    : { data: [] }

  return (
    <div>
      <Link href="/dashboard/payroll" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800 mb-2">
        <ArrowLeft className="w-4 h-4" /> Payroll
      </Link>
      <Header title={`Payroll – ${runLabel(run)}`} description="Edit the month's figures, then finalise to raise the payments" />
      <PayrollRunView
        run={run as PayrollRun}
        initialLines={(lines.data as PayrollLine[]) ?? []}
        settings={settings}
        requests={(requests ?? []) as { id: string; reference: string; status: string; amount: number; purpose: string }[]}
      />
    </div>
  )
}
