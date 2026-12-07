'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { Modal } from '@/components/ui/modal'
import { Input, Textarea, Select } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { DEFAULT_TAX_SETTINGS, type SupplyType } from '@/types/finance'
import {
  daysOverdue, expectedWithholding, invoiceBalance, SALES_DOCUMENT_LABELS,
  type Customer, type SalesDocumentKind, type SalesInvoice,
} from '@/types/sales'
import {
  DocumentList, FilePicker, formatMoney, InvoiceStatusBadge, Row, todayISO, uploadSalesDocument,
} from '@/components/sales/shared'

const VAT = DEFAULT_TAX_SETTINGS.vat_rate

interface NewProps {
  open: boolean
  onClose: () => void
  onCreated: () => void
  customers: Customer[]
  projects: { id: string; name: string }[]
  revenueAccounts: { code: string; name: string }[]
  onNewCustomer: () => void
}

export function NewInvoiceModal(props: NewProps) {
  return (
    <Modal open={props.open} onClose={props.onClose} title="Record a sales invoice" size="lg">
      <NewInvoiceForm {...props} />
    </Modal>
  )
}

function NewInvoiceForm({ onClose, onCreated, customers, projects, revenueAccounts, onNewCustomer }: NewProps) {
  const today = todayISO()
  const blank = {
    invoice_number: '', invoice_date: today, due_date: '', customer_id: '', project_id: '',
    revenue_coa_code: '', supply_type: 'goods' as SupplyType, description: '', amount_before_vat: '',
    vat_applies: true, vat_amount: '',
  }
  const [f, setF] = useState(blank)
  const [vatEdited, setVatEdited] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)

  const base = Number(f.amount_before_vat) || 0
  const autoVat = Math.round(base * VAT * 100) / 100
  const vat = !f.vat_applies ? 0 : vatEdited ? Number(f.vat_amount) || 0 : autoVat
  const customer = customers.find((c) => c.id === f.customer_id)
  const wht = expectedWithholding(base, f.supply_type, !!customer?.withholds_tax)

  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setF((p) => ({ ...p, [k]: e.target.value }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!f.invoice_number.trim()) { toast.error('Enter the invoice number printed on the invoice'); return }
    if (!f.customer_id) { toast.error('Choose the customer'); return }
    if (base <= 0) { toast.error('Enter the amount before VAT'); return }
    if (!f.description.trim()) { toast.error('Describe what was sold'); return }
    setBusy(true)
    try {
      const res = await fetch('/api/finance/sales-invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoice_number: f.invoice_number, invoice_date: f.invoice_date, due_date: f.due_date || null,
          customer_id: f.customer_id, project_id: f.project_id || null, revenue_coa_code: f.revenue_coa_code || null,
          supply_type: f.supply_type, description: f.description, amount_before_vat: base, vat_amount: vat,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not record the invoice')
      if (file) {
        try {
          await uploadSalesDocument(file, { invoice_id: data.id }, 'sales_invoice')
        } catch (err) {
          toast.error(`Invoice saved, but the copy did not upload: ${err instanceof Error ? err.message : ''}`)
        }
      }
      toast.success(`Invoice ${data.invoice_number} recorded`)
      onCreated()
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not record the invoice')
    } finally {
      setBusy(false)
    }
  }

  return (
      <form onSubmit={submit} className="p-5 space-y-4">
        <p className="text-xs text-slate-500 bg-slate-50 rounded-lg px-3 py-2">
          Issue the invoice on the fiscal machine or the authorised pad first, then record it here exactly as printed.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input label="Invoice number *" value={f.invoice_number} onChange={set('invoice_number')} placeholder="As printed" />
          <Input label="Invoice date *" type="date" max={today} value={f.invoice_date} onChange={set('invoice_date')} />
          <Input label="Due date" type="date" min={f.invoice_date} value={f.due_date} onChange={set('due_date')} />
        </div>
        <div>
          <Select label="Customer *" value={f.customer_id} onChange={set('customer_id')}>
            <option value="">— Choose —</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.tin ? ` · TIN ${c.tin}` : ''}</option>)}
          </Select>
          <button type="button" onClick={onNewCustomer} className="text-xs text-blue-600 hover:underline mt-1">+ New customer</button>
        </div>
        <Textarea label="What was sold *" rows={2} value={f.description} onChange={set('description')} />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Select label="Supply" value={f.supply_type} onChange={set('supply_type')}>
            <option value="goods">Goods</option>
            <option value="service">Service</option>
          </Select>
          <Select label="Project" value={f.project_id} onChange={set('project_id')}>
            <option value="">— None —</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Select label="Revenue account" value={f.revenue_coa_code} onChange={set('revenue_coa_code')}>
            <option value="">— Choose —</option>
            {revenueAccounts.map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
          </Select>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Amount before VAT (ETB) *" type="number" min="0" step="0.01" value={f.amount_before_vat} onChange={set('amount_before_vat')} />
          <div>
            <Input label="VAT (ETB)" type="number" min="0" step="0.01" disabled={!f.vat_applies}
              value={!f.vat_applies ? '0' : vatEdited ? f.vat_amount : autoVat ? String(autoVat) : ''}
              onChange={(e) => { setVatEdited(true); setF((p) => ({ ...p, vat_amount: e.target.value })) }} />
            <label className="flex items-center gap-1.5 text-xs text-slate-500 mt-1">
              <input type="checkbox" checked={f.vat_applies} onChange={(e) => setF((p) => ({ ...p, vat_applies: e.target.checked }))} />
              VAT {Math.round(VAT * 100)}% applies
            </label>
          </div>
        </div>
        <div className="bg-slate-50 rounded-lg px-3 py-2">
          <Row label="Invoice total">{formatMoney(base + vat)}</Row>
          {wht > 0 && <Row label="Customer will withhold (3%)">{formatMoney(wht)}</Row>}
          {wht > 0 && <Row label="Expected in the bank">{formatMoney(base + vat - wht)}</Row>}
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Copy of the invoice (optional)</label>
          <FilePicker file={file} onChange={setFile} hint="Photo or scan of the machine / pad invoice" />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Record invoice'}</Button>
        </div>
      </form>
  )
}

interface DetailProps {
  invoice: SalesInvoice | null
  onClose: () => void
  onChanged: () => void
}

export function InvoiceDetailModal(props: DetailProps) {
  const { invoice, onClose } = props
  return (
    <Modal open={!!invoice} onClose={onClose} title={invoice ? `Invoice ${invoice.invoice_number}` : ''} size="lg">
      {invoice && <InvoiceDetail key={invoice.id} {...props} invoice={invoice} />}
    </Modal>
  )
}

function InvoiceDetail({ invoice, onClose, onChanged }: DetailProps & { invoice: SalesInvoice }) {
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [kind, setKind] = useState<SalesDocumentKind>('sales_invoice')
  const [busy, setBusy] = useState(false)

  const inv = invoice
  const overdue = daysOverdue(inv, todayISO())
  const activeAllocations = (inv.allocations ?? []).filter((a) => a.collection?.status === 'active')

  async function doVoid() {
    if (!reason.trim()) { toast.error('Give a reason'); return }
    setBusy(true)
    try {
      const res = await fetch(`/api/finance/sales-invoices/${inv.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'void', reason }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error ?? 'Could not void')
      toast.success(`Invoice ${inv.invoice_number} voided`)
      onChanged()
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not void')
    } finally {
      setBusy(false)
    }
  }

  async function attach() {
    if (!file) return
    setBusy(true)
    try {
      await uploadSalesDocument(file, { invoice_id: inv.id }, kind)
      toast.success('Copy attached')
      setFile(null)
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setBusy(false)
    }
  }

  return (
      <div className="p-5 space-y-4">
        <div className="flex items-center gap-2 flex-wrap">
          <InvoiceStatusBadge status={inv.status} overdue={overdue} />
          <span className="text-sm text-slate-600">{inv.customer?.name}</span>
          {inv.customer?.tin && <span className="text-xs text-slate-400">TIN {inv.customer.tin}</span>}
        </div>
        <p className="text-sm text-slate-700">{inv.description}</p>
        <div className="divide-y divide-slate-100">
          <Row label="Invoice date">{format(new Date(inv.invoice_date), 'd MMM yyyy')}</Row>
          {inv.due_date && <Row label="Due">{format(new Date(inv.due_date), 'd MMM yyyy')}</Row>}
          {inv.project?.name && <Row label="Project">{inv.project.name}</Row>}
          <Row label="Before VAT">{formatMoney(inv.amount_before_vat)}</Row>
          <Row label="VAT">{formatMoney(inv.vat_amount)}</Row>
          <Row label="Total">{formatMoney(inv.total)}</Row>
          {Number(inv.wht_expected) > 0 && <Row label="Expected withholding">{formatMoney(inv.wht_expected)}</Row>}
          <Row label="Settled (cash + withholding)">{formatMoney(inv.amount_settled)}</Row>
          <Row label="Balance"><strong>{formatMoney(invoiceBalance(inv))}</strong></Row>
        </div>
        {inv.status === 'void' && inv.void_reason && (
          <p className="text-xs text-slate-500 bg-slate-50 rounded-lg px-3 py-2">Voided: {inv.void_reason}</p>
        )}

        {activeAllocations.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold text-slate-500 uppercase mb-1">Collections</h4>
            <ul className="text-sm space-y-0.5">
              {activeAllocations.map((a, i) => (
                <li key={i} className="flex justify-between">
                  <span>{a.collection?.reference} · {a.collection?.received_date}</span>
                  <span>{formatMoney(a.amount)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <h4 className="text-xs font-semibold text-slate-500 uppercase mb-1">Copies</h4>
          <DocumentList docs={inv.documents} />
          {inv.status !== 'void' && (
            <div className="flex flex-wrap items-end gap-2 mt-2">
              <select value={kind} onChange={(e) => setKind(e.target.value as SalesDocumentKind)}
                className="px-2 py-2 border border-slate-200 rounded-lg text-xs">
                {(['sales_invoice', 'wht_certificate', 'other'] as SalesDocumentKind[]).map((k) =>
                  <option key={k} value={k}>{SALES_DOCUMENT_LABELS[k]}</option>)}
              </select>
              <div className="flex-1 min-w-40"><FilePicker file={file} onChange={setFile} hint="Add a copy" /></div>
              <Button size="sm" onClick={attach} disabled={!file || busy}>Attach</Button>
            </div>
          )}
        </div>

        {inv.status !== 'void' && (
          voiding ? (
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <Input label="Why void it?" value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. cancelled on the machine, wrong customer" />
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setVoiding(false)}>Back</Button>
                <Button variant="destructive" size="sm" onClick={doVoid} disabled={busy}>Void invoice</Button>
              </div>
            </div>
          ) : (
            <div className="flex justify-between items-center border-t border-slate-100 pt-3">
              <span className="text-xs text-slate-400">
                {Number(inv.amount_settled) > 0 ? 'Void its collections first to void this invoice.' : 'Recorded wrongly? Void it and record it again.'}
              </span>
              <Button variant="outline" size="sm" onClick={() => setVoiding(true)} disabled={Number(inv.amount_settled) > 0}>Void</Button>
            </div>
          )
        )}
      </div>
  )
}
