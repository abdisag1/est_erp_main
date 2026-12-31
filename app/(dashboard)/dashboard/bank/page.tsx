import { redirect } from 'next/navigation'
import { Header } from '@/components/layout/Header'
import { BankModule } from '@/components/bank/BankModule'
import { getCurrentUser } from '@/lib/auth'
import { financeAdminClient } from '@/lib/finance-actions'
import { SALES_ROLES } from '@/lib/finance-sales'
import { defaultReportPeriod } from '@/lib/finance-reports'
import { buildBankMonth, type BankMonth } from '@/lib/finance-bank'

export default async function BankPage() {
  const { user, profile } = await getCurrentUser()
  if (!user) return null
  if (!profile || !SALES_ROLES.includes(profile.role)) redirect('/dashboard')

  // Same rule as the reports: last month during the first ten days, else this month.
  const [year, month] = defaultReportPeriod().from.split('-').map(Number)
  let initial: BankMonth | null = null
  let initialError: string | null = null
  try {
    const r = await buildBankMonth(financeAdminClient(), year, month)
    if (r.ok) initial = r.data
    else initialError = r.error
  } catch { /* the module shows the error and can retry */ }

  return (
    <div>
      <Header
        title="Bank & cash"
        description="Ending balance of each account every month, and which account each payment went through"
      />
      <BankModule initialMonth={{ year, month }} initial={initial} initialError={initialError} />
    </div>
  )
}
