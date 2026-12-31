import { createClient } from '@/lib/supabase/server'
import { getCurrentUser } from '@/lib/auth'
import { Header } from '@/components/layout/Header'
import { FinanceModule } from '@/components/finance/FinanceModule'
import type {
  PaymentRequest, Vendor, CostCenter, ChartAccount,
} from '@/types/finance'

const LIST_SELECT = `*,
  requester:profiles!payment_requests_requester_id_fkey(id, name, role),
  approver:profiles!payment_requests_approved_by_fkey(id, name),
  payer:profiles!payment_requests_paid_by_fkey(id, name),
  vendor:vendors(id, name),
  project:projects(id, name, lead_id),
  cost_center:cost_centers(id, code, name)`

export default async function FinancePage() {
  const supabase = await createClient()
  const { user, profile } = await getCurrentUser()
  if (!user) return null

  const role = profile?.role ?? 'operations'

  const [
    { data: requests },
    { data: projects },
    { data: vendors },
    { data: costCenters },
    { data: accounts },
    { data: people },
    { data: banks },
  ] = await Promise.all([
    supabase.from('payment_requests').select(LIST_SELECT).order('created_at', { ascending: false }).limit(1000),
    supabase.from('projects').select('id, name, lead_id').eq('status', 'active').order('name'),
    supabase.from('vendors').select('*').order('name'),
    supabase.from('cost_centers').select('*').order('code'),
    supabase.from('chart_of_accounts').select('*').order('code'),
    supabase.from('profiles').select('id, name').eq('status', 'active').order('name'),
    // Empty until migration 0011 has run.
    supabase.from('bank_accounts').select('id, name, kind').eq('is_active', true).order('name'),
  ])

  return (
    <div>
      <Header
        title="Finance"
        description="Request, approve and settle payments, match receipts, declare small payments and track project spend"
      />
      <FinanceModule
        currentUser={{ id: user.id, name: profile?.name ?? 'You', role }}
        initialRequests={(requests as PaymentRequest[]) ?? []}
        projects={(projects as { id: string; name: string; lead_id: string | null }[]) ?? []}
        people={(people as { id: string; name: string }[]) ?? []}
        vendors={(vendors as Vendor[]) ?? []}
        costCenters={(costCenters as CostCenter[]) ?? []}
        accounts={(accounts as ChartAccount[]) ?? []}
        bankAccounts={(banks as { id: string; name: string; kind: string }[]) ?? []}
      />
    </div>
  )
}
