import { redirect } from 'next/navigation'
import { Header } from '@/components/layout/Header'
import { PayrollModule } from '@/components/payroll/PayrollModule'
import { getCurrentUser } from '@/lib/auth'
import { financeAdminClient } from '@/lib/finance-actions'
import { SALES_ROLES } from '@/lib/finance-sales'
import { MIGRATION_MISSING, loadPayrollSettings } from '@/lib/payroll'
import type { Employee, PayrollRun } from '@/types/payroll'

export default async function PayrollPage() {
  const { user, profile } = await getCurrentUser()
  if (!user) return null
  if (!profile || !SALES_ROLES.includes(profile.role)) redirect('/dashboard')

  const db = financeAdminClient()
  const [runs, employees, people, settings] = await Promise.all([
    db.from('payroll_runs').select('*').order('year', { ascending: false }).order('month', { ascending: false }).limit(60),
    db.from('employees').select('*').order('full_name'),
    db.from('profiles').select('id, name').eq('status', 'active').order('name'),
    loadPayrollSettings(db),
  ])
  const setupError = runs.error || employees.error ? MIGRATION_MISSING : null

  return (
    <div>
      <Header title="Payroll" description="Monthly salaries, income tax and pension, and the employee list" />
      <PayrollModule
        setupError={setupError}
        initialRuns={(runs.data as PayrollRun[]) ?? []}
        initialEmployees={(employees.data as Employee[]) ?? []}
        people={(people.data as { id: string; name: string }[]) ?? []}
        settings={settings}
      />
    </div>
  )
}
