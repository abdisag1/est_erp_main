import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { Header } from '@/components/layout/Header'
import { SalesModule } from '@/components/sales/SalesModule'
import { COLLECTION_SELECT, INVOICE_SELECT, SALES_ROLES } from '@/lib/finance-sales'
import type { BankAccount, Collection, Customer, SalesInvoice } from '@/types/sales'

export default async function SalesPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !SALES_ROLES.includes(profile.role)) redirect('/dashboard')

  // RLS lets finance roles read these tables directly.
  const [
    { data: customers },
    { data: invoices },
    { data: collections },
    { data: banks },
    { data: projects },
    { data: accounts },
    { data: leads },
  ] = await Promise.all([
    supabase.from('customers').select('*').order('name'),
    supabase.from('sales_invoices').select(INVOICE_SELECT).order('invoice_date', { ascending: false }).limit(1000),
    supabase.from('collections').select(COLLECTION_SELECT).order('received_date', { ascending: false }).limit(1000),
    supabase.from('bank_accounts').select('*').eq('is_active', true).order('name'),
    supabase.from('projects').select('id, name').eq('status', 'active').order('name'),
    supabase.from('chart_of_accounts').select('code, name').eq('class', 'revenue').order('code'),
    supabase.from('leads').select('id, name, organization').eq('funnel_status', 'sale').order('name'),
  ])

  return (
    <div>
      <Header
        title="Sales & collections"
        description="Record invoices from the fiscal machine or pad, money received and withholding certificates"
      />
      <SalesModule
        initialCustomers={(customers as Customer[]) ?? []}
        initialInvoices={(invoices as unknown as SalesInvoice[]) ?? []}
        initialCollections={(collections as unknown as Collection[]) ?? []}
        bankAccounts={(banks as BankAccount[]) ?? []}
        projects={projects ?? []}
        revenueAccounts={accounts ?? []}
        wonLeads={leads ?? []}
      />
    </div>
  )
}
