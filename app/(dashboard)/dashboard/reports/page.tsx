import { redirect } from 'next/navigation'
import { Header } from '@/components/layout/Header'
import { ReportsModule } from '@/components/reports/ReportsModule'
import { getCurrentUser } from '@/lib/auth'
import { financeAdminClient } from '@/lib/finance-actions'
import { SALES_ROLES } from '@/lib/finance-sales'
import { buildTaxReport, defaultReportPeriod } from '@/lib/finance-reports'

export default async function ReportsPage() {
  const { user, profile } = await getCurrentUser()
  if (!user) return null
  if (!profile || !SALES_ROLES.includes(profile.role)) redirect('/dashboard')

  const period = defaultReportPeriod()

  let initial = null
  try { initial = await buildTaxReport(financeAdminClient(), period) } catch { /* the module shows the error and can retry */ }

  return (
    <div>
      <Header
        title="Tax & income reports"
        description="Monthly VAT registers, withholding to remit and credits, and income against spending"
      />
      <ReportsModule initialPeriod={period} initial={initial} />
    </div>
  )
}
