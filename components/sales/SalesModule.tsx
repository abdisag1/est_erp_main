'use client'

import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { AlertTriangle, Banknote, FileText, Plus, Wallet } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  collectionUnallocated, daysOverdue, invoiceBalance,
  type BankAccount, type Collection, type Customer, type SalesInvoice,
} from '@/types/sales'
import { formatMoney, InvoiceStatusBadge, todayISO } from '@/components/sales/shared'
import { CustomerModal } from '@/components/sales/CustomerModal'
import { InvoiceDetailModal, NewInvoiceModal } from '@/components/sales/InvoiceModals'
import { CollectionDetailModal, NewCollectionModal } from '@/components/sales/CollectionModals'

type TabKey = 'invoices' | 'collections' | 'customers'
type InvoiceFilter = 'unpaid' | 'overdue' | 'all'

interface Props {
  initialCustomers: Customer[]
  initialInvoices: SalesInvoice[]
  initialCollections: Collection[]
  bankAccounts: BankAccount[]
  projects: { id: string; name: string }[]
  revenueAccounts: { code: string; name: string }[]
  wonLeads: { id: string; name: string; organization: string | null }[]
}

export function SalesModule(props: Props) {
  const { bankAccounts, projects, revenueAccounts, wonLeads } = props
  const [customers, setCustomers] = useState(props.initialCustomers)
  const [invoices, setInvoices] = useState(props.initialInvoices)
  const [collections, setCollections] = useState(props.initialCollections)
  const [tab, setTab] = useState<TabKey>('invoices')
  const [filter, setFilter] = useState<InvoiceFilter>('unpaid')
  const [search, setSearch] = useState('')

  const [newInvoice, setNewInvoice] = useState(false)
  const [newCollection, setNewCollection] = useState<{ customerId: string | null } | null>(null)
  const [customerModal, setCustomerModal] = useState<{ customer: Customer | null } | null>(null)
  const [invoiceId, setInvoiceId] = useState<string | null>(null)
  const [collectionId, setCollectionId] = useState<string | null>(null)

  const today = todayISO()
  const month = today.slice(0, 7)

  const reload = useCallback(async () => {
    try {
      const [i, c, cu] = await Promise.all([
        fetch('/api/finance/sales-invoices').then((r) => r.ok ? r.json() : Promise.reject(r)),
        fetch('/api/finance/collections').then((r) => r.ok ? r.json() : Promise.reject(r)),
        fetch('/api/finance/customers').then((r) => r.ok ? r.json() : Promise.reject(r)),
      ])
      setInvoices(i); setCollections(c); setCustomers(cu)
    } catch {
      toast.error('Could not refresh. Reload the page.')
    }
  }, [])

  // ── Figures ──
  const live = invoices.filter((i) => i.status !== 'void')
  const outstanding = live.reduce((s, i) => s + invoiceBalance(i), 0)
  const overdueList = live.filter((i) => daysOverdue(i, today) > 0)
  const overdue = overdueList.reduce((s, i) => s + invoiceBalance(i), 0)
  const activeCollections = collections.filter((c) => c.status === 'active')
  const collectedMonth = activeCollections.filter((c) => c.received_date.startsWith(month)).reduce((s, c) => s + Number(c.amount), 0)
  const invoicedMonth = live.filter((i) => i.invoice_date.startsWith(month)).reduce((s, i) => s + Number(i.total), 0)

  const tiles = [
    { label: 'Receivable', value: formatMoney(outstanding), icon: Wallet, color: 'text-purple-600', bg: 'bg-purple-50' },
    { label: `Overdue (${overdueList.length})`, value: formatMoney(overdue), icon: AlertTriangle, color: overdue > 0 ? 'text-red-600' : 'text-slate-500', bg: 'bg-red-50' },
    { label: 'Collected this month', value: formatMoney(collectedMonth), icon: Banknote, color: 'text-green-600', bg: 'bg-green-50' },
    { label: 'Invoiced this month', value: formatMoney(invoicedMonth), icon: FileText, color: 'text-blue-600', bg: 'bg-blue-50' },
  ]

  const byCustomer = (() => {
    const m = new Map<string, { balance: number; overdue: number; advance: number }>()
    for (const c of customers) m.set(c.id, { balance: 0, overdue: 0, advance: 0 })
    for (const i of invoices) {
      const e = m.get(i.customer_id); if (!e) continue
      e.balance += invoiceBalance(i)
      if (daysOverdue(i, today) > 0) e.overdue += invoiceBalance(i)
    }
    for (const c of collections) {
      const e = m.get(c.customer_id); if (e) e.advance += collectionUnallocated(c)
    }
    return m
  })()

  const q = search.trim().toLowerCase()
  const shownInvoices = invoices.filter((i) => {
    if (filter === 'unpaid' && !['open', 'partly_paid'].includes(i.status)) return false
    if (filter === 'overdue' && daysOverdue(i, today) === 0) return false
    return !q || i.invoice_number.toLowerCase().includes(q) || (i.customer?.name ?? '').toLowerCase().includes(q) || i.description.toLowerCase().includes(q)
  })
  const shownCollections = collections.filter((c) =>
    !q || (c.reference ?? '').toLowerCase().includes(q) || (c.customer?.name ?? '').toLowerCase().includes(q) || (c.transaction_ref ?? '').toLowerCase().includes(q))
  const shownCustomers = customers.filter((c) => !q || c.name.toLowerCase().includes(q) || (c.tin ?? '').includes(q))

  const selectedInvoice = invoices.find((i) => i.id === invoiceId) ?? null
  const selectedCollection = collections.find((c) => c.id === collectionId) ?? null

  const tabs: { key: TabKey; label: string }[] = [
    { key: 'invoices', label: 'Invoices' },
    { key: 'collections', label: 'Collections' },
    { key: 'customers', label: 'Customers' },
  ]

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {tiles.map((t) => (
          <div key={t.label} className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-slate-500">{t.label}</span>
              <div className={cn('w-7 h-7 rounded-lg flex items-center justify-center', t.bg)}>
                <t.icon className={cn('w-4 h-4', t.color)} />
              </div>
            </div>
            <p className={cn('text-lg lg:text-xl font-bold', t.color)}>{t.value}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 bg-slate-100 rounded-lg p-1">
            {tabs.map((t) => (
              <button key={t.key} onClick={() => setTab(t.key)}
                className={cn('px-3 py-1.5 text-xs font-medium rounded-md transition-colors',
                  tab === t.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700')}>
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'invoices' && (
            <select value={filter} onChange={(e) => setFilter(e.target.value as InvoiceFilter)}
              className="px-2 py-1.5 border border-slate-200 rounded-lg text-xs bg-white">
              <option value="unpaid">Unpaid</option>
              <option value="overdue">Overdue</option>
              <option value="all">All</option>
            </select>
          )}
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search"
            className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs w-40" />
        </div>
        <div className="flex gap-2">
          <button onClick={() => setNewCollection({ customerId: null })}
            className="flex items-center gap-2 px-3 py-2 text-sm font-medium border border-slate-200 bg-white rounded-lg hover:bg-slate-50">
            <Banknote className="w-4 h-4" /> Money received
          </button>
          <button
            onClick={() => (tab === 'customers' ? setCustomerModal({ customer: null }) : setNewInvoice(true))}
            className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white rounded-lg"
            style={{ background: 'var(--color-primary)' }}>
            <Plus className="w-4 h-4" /> {tab === 'customers' ? 'New customer' : 'Record invoice'}
          </button>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="divide-y divide-slate-100">
          {tab === 'invoices' && (shownInvoices.length === 0
            ? <p className="text-sm text-slate-400 text-center py-12">{filter === 'all' ? 'No invoices recorded yet.' : 'Nothing here.'}</p>
            : shownInvoices.map((i) => (
              <button key={i.id} onClick={() => setInvoiceId(i.id)}
                className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-slate-50">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-slate-900">{formatMoney(i.total)}</span>
                    <InvoiceStatusBadge status={i.status} overdue={daysOverdue(i, today)} />
                    {i.status === 'partly_paid' && <span className="text-xs text-slate-500">balance {formatMoney(invoiceBalance(i))}</span>}
                    {!i.documents?.length && i.status !== 'void' && <span className="text-xs text-amber-600">no copy</span>}
                  </div>
                  <p className="text-xs text-slate-500 truncate mt-0.5">{i.customer?.name} · {i.description}</p>
                  <p className="text-xs text-slate-400 mt-0.5">{i.invoice_number}{i.project?.name ? ` · ${i.project.name}` : ''}</p>
                </div>
                <span className="text-xs text-slate-400 whitespace-nowrap">{format(new Date(i.invoice_date), 'MMM d')}</span>
              </button>
            )))}

          {tab === 'collections' && (shownCollections.length === 0
            ? <p className="text-sm text-slate-400 text-center py-12">No collections recorded yet.</p>
            : shownCollections.map((c) => (
              <button key={c.id} onClick={() => setCollectionId(c.id)}
                className={cn('w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-slate-50', c.status === 'void' && 'opacity-50')}>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-slate-900">{formatMoney(c.amount)}</span>
                    {Number(c.wht_amount) > 0 && <span className="text-xs text-slate-500">+ WHT {formatMoney(c.wht_amount)}</span>}
                    {c.status === 'void' && <span className="text-xs text-slate-400">void</span>}
                    {collectionUnallocated(c) > 0 && <span className="text-xs text-amber-700">advance {formatMoney(collectionUnallocated(c))}</span>}
                  </div>
                  <p className="text-xs text-slate-500 truncate mt-0.5">
                    {c.customer?.name}{c.allocations?.length ? ` · ${c.allocations.map((a) => a.invoice?.invoice_number).join(', ')}` : ''}
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">{c.reference}{c.transaction_ref ? ` · ${c.transaction_ref}` : ''}{c.bank_account?.name ? ` · ${c.bank_account.name}` : ''}</p>
                </div>
                <span className="text-xs text-slate-400 whitespace-nowrap">{format(new Date(c.received_date), 'MMM d')}</span>
              </button>
            )))}

          {tab === 'customers' && (shownCustomers.length === 0
            ? <p className="text-sm text-slate-400 text-center py-12">No customers yet. Add one, or start from a won lead.</p>
            : shownCustomers.map((c) => {
              const f = byCustomer.get(c.id)
              return (
                <div key={c.id} className="flex items-center gap-3 px-4 py-3">
                  <button onClick={() => setCustomerModal({ customer: c })} className="flex-1 min-w-0 text-left">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-slate-900">{c.name}</span>
                      {c.withholds_tax && <span className="text-xs text-slate-500">withholds 3%</span>}
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5">{[c.tin && `TIN ${c.tin}`, c.phone].filter(Boolean).join(' · ') || '—'}</p>
                  </button>
                  <div className="text-right text-xs">
                    <p className="font-semibold text-slate-800">{formatMoney(f?.balance ?? 0)}</p>
                    {!!f?.overdue && <p className="text-red-600">overdue {formatMoney(f.overdue)}</p>}
                    {!!f?.advance && <p className="text-amber-700">advance {formatMoney(f.advance)}</p>}
                  </div>
                  <button onClick={() => setNewCollection({ customerId: c.id })} title="Money received"
                    className="p-2 rounded-lg hover:bg-slate-100 text-slate-500"><Banknote className="w-4 h-4" /></button>
                </div>
              )
            }))}
        </div>
      </div>

      <NewInvoiceModal open={newInvoice} onClose={() => setNewInvoice(false)} onCreated={reload}
        customers={customers} projects={projects} revenueAccounts={revenueAccounts}
        onNewCustomer={() => setCustomerModal({ customer: null })} />
      <NewCollectionModal open={!!newCollection} onClose={() => setNewCollection(null)} onCreated={reload}
        customers={customers} invoices={invoices} bankAccounts={bankAccounts} customerId={newCollection?.customerId} />
      <CustomerModal open={!!customerModal} customer={customerModal?.customer} wonLeads={wonLeads}
        onClose={() => setCustomerModal(null)}
        onSaved={(c) => setCustomers((prev) => [...prev.filter((x) => x.id !== c.id), c].sort((a, b) => a.name.localeCompare(b.name)))} />
      <InvoiceDetailModal invoice={selectedInvoice} onClose={() => setInvoiceId(null)} onChanged={reload} />
      <CollectionDetailModal collection={selectedCollection} onClose={() => setCollectionId(null)} onChanged={reload} />
    </div>
  )
}
