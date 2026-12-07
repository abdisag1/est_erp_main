'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { Modal } from '@/components/ui/modal'
import { Input, Textarea, Select } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  allocateOldestFirst, collectionUnallocated, COLLECTION_METHOD_LABELS, invoiceBalance,
  type BankAccount, type Collection, type CollectionMethod, type Customer, type SalesInvoice,
} from '@/types/sales'
import { DocumentList, FilePicker, formatMoney, Row, todayISO, uploadSalesDocument } from '@/components/sales/shared'

interface NewProps {
  open: boolean
  onClose: () => void
  onCreated: () => void
  customers: Customer[]
  invoices: SalesInvoice[]
  bankAccounts: BankAccount[]
  /** Pre-select a customer (e.g. from an invoice). */
  customerId?: string | null
}

export function NewCollectionModal(props: NewProps) {
  return (
    <Modal open={props.open} onClose={props.onClose} title="Record money received" size="lg">
      <NewCollectionForm {...props} />
    </Modal>
  )
}

function NewCollectionForm({ onClose, onCreated, customers, invoices, bankAccounts, customerId }: NewProps) {
  const today = todayISO()
  const [customer, setCustomer] = useState(customerId ?? '')
  const [date, setDate] = useState(today)
  const [amount, setAmount] = useState('')
  const [wht, setWht] = useState('')
  const [certificate, setCertificate] = useState('')
  const [method, setMethod] = useState<CollectionMethod>('bank_transfer')
  const [bank, setBank] = useState(bankAccounts[0]?.id ?? '')
  const [txRef, setTxRef] = useState('')
  const [notes, setNotes] = useState('')
  const [alloc, setAlloc] = useState<Record<string, string>>({})
  const [touched, setTouched] = useState(false)
  const [proof, setProof] = useState<File | null>(null)
  const [cert, setCert] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)

  const open_ = useMemo(() => invoices
    .filter((i) => i.customer_id === customer && ['open', 'partly_paid'].includes(i.status))
    .sort((a, b) => a.invoice_date.localeCompare(b.invoice_date) || a.invoice_number.localeCompare(b.invoice_number)),
  [invoices, customer])

  const received = (Number(amount) || 0) + (Number(wht) || 0)
  const expectedWht = open_.reduce((s, i) => s + Number(i.wht_expected), 0)

  // Oldest first, until the user edits a line.
  const shown: Record<string, string> = touched
    ? alloc
    : Object.fromEntries(allocateOldestFirst(open_, received).map((a) => [a.invoice_id, String(a.amount)]))
  function editLine(id: string, v: string) {
    setAlloc({ ...shown, [id]: v })
    setTouched(true)
  }

  const allocated = Object.values(shown).reduce((s, v) => s + (Number(v) || 0), 0)
  const left = Math.round((received - allocated) * 100) / 100
  const needsBank = method === 'bank_transfer' || method === 'check'

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!customer) { toast.error('Choose the customer'); return }
    if (received <= 0) { toast.error('Enter the amount received'); return }
    if (Number(wht) > 0 && !certificate.trim()) { toast.error('Enter the withholding certificate number'); return }
    if (needsBank && !bank) { toast.error('Choose the bank account'); return }
    if (left < -0.01) { toast.error('You allocated more than was received'); return }
    for (const inv of open_) {
      if ((Number(shown[inv.id]) || 0) > invoiceBalance(inv) + 0.01) { toast.error(`${inv.invoice_number}: more than its balance`); return }
    }
    setBusy(true)
    try {
      const res = await fetch('/api/finance/collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: customer, received_date: date, amount: Number(amount) || 0, wht_amount: Number(wht) || 0,
          wht_certificate_number: certificate || null, method, bank_account_id: needsBank ? bank : null,
          transaction_ref: txRef || null, notes: notes || null,
          allocations: Object.entries(shown).map(([invoice_id, v]) => ({ invoice_id, amount: Number(v) || 0 })).filter((a) => a.amount > 0),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not record the collection')
      const uploads: Promise<unknown>[] = []
      if (proof) uploads.push(uploadSalesDocument(proof, { collection_id: data.id }, 'customer_payment'))
      if (cert) uploads.push(uploadSalesDocument(cert, { collection_id: data.id }, 'wht_certificate'))
      const failed = (await Promise.allSettled(uploads)).filter((r) => r.status === 'rejected').length
      if (failed) toast.error('Collection saved, but a file did not upload. Attach it from the collection.')
      toast.success(`Collection ${data.reference} recorded`)
      onCreated()
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not record the collection')
    } finally {
      setBusy(false)
    }
  }

  return (
      <form onSubmit={submit} className="p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select label="Customer *" value={customer} onChange={(e) => { setCustomer(e.target.value); setTouched(false) }}>
            <option value="">— Choose —</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Input label="Date received *" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Amount received (ETB) *" type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <div>
            <Input label="Withheld by the customer (ETB)" type="number" min="0" step="0.01" value={wht} onChange={(e) => setWht(e.target.value)} placeholder="0.00" />
            {expectedWht > 0 && !wht && (
              <p className="text-xs text-slate-500 mt-1">Expected on open invoices: {formatMoney(expectedWht)}</p>
            )}
          </div>
        </div>
        {Number(wht) > 0 && (
          <Input label="Withholding certificate number *" value={certificate} onChange={(e) => setCertificate(e.target.value)} />
        )}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Select label="Method" value={method} onChange={(e) => setMethod(e.target.value as CollectionMethod)}>
            {Object.entries(COLLECTION_METHOD_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
          {needsBank && (
            <Select label="Into account *" value={bank} onChange={(e) => setBank(e.target.value)}>
              <option value="">— Choose —</option>
              {bankAccounts.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          )}
          <Input label={method === 'check' ? 'Cheque number' : 'Transaction ref (FT…)'} value={txRef} onChange={(e) => setTxRef(e.target.value)} />
        </div>

        {customer && (
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <div className="flex items-center justify-between px-3 py-2 bg-slate-50 text-xs">
              <span className="font-semibold text-slate-600">Apply to invoices</span>
              {touched && <button type="button" className="text-blue-600 hover:underline" onClick={() => setTouched(false)}>Oldest first</button>}
            </div>
            {open_.length === 0 ? (
              <p className="text-xs text-slate-400 px-3 py-3">No open invoices: the whole amount stays as an advance.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {open_.map((inv) => (
                  <div key={inv.id} className="flex items-center gap-3 px-3 py-2">
                    <div className="flex-1 min-w-0 text-xs">
                      <span className="font-medium text-slate-800">{inv.invoice_number}</span>
                      <span className="text-slate-400"> · {inv.invoice_date} · balance {formatMoney(invoiceBalance(inv))}</span>
                    </div>
                    <input type="number" min="0" step="0.01" value={shown[inv.id] ?? ''} placeholder="0.00"
                      onChange={(e) => editLine(inv.id, e.target.value)}
                      className="w-32 px-2 py-1.5 border border-slate-200 rounded-md text-sm text-right" />
                  </div>
                ))}
              </div>
            )}
            <div className="flex justify-between px-3 py-2 bg-slate-50 text-xs">
              <span className="text-slate-500">Cash + withholding {formatMoney(received)}</span>
              <span className={left < -0.01 ? 'text-red-600 font-semibold' : left > 0.01 ? 'text-amber-700' : 'text-green-700'}>
                {left < -0.01 ? `Over by ${formatMoney(-left)}` : left > 0.01 ? `${formatMoney(left)} left as advance` : 'Fully applied'}
              </span>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Bank advice / screenshot</label>
            <FilePicker file={proof} onChange={setProof} hint="Optional" />
          </div>
          {Number(wht) > 0 && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Withholding certificate</label>
              <FilePicker file={cert} onChange={setCert} hint="Photo or scan" />
            </div>
          )}
        </div>
        <Textarea label="Notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || left < -0.01}>{busy ? 'Saving…' : 'Record collection'}</Button>
        </div>
      </form>
  )
}

interface DetailProps {
  collection: Collection | null
  onClose: () => void
  onChanged: () => void
}

export function CollectionDetailModal(props: DetailProps) {
  const { collection, onClose } = props
  return (
    <Modal open={!!collection} onClose={onClose} title={collection ? `Collection ${collection.reference}` : ''} size="lg">
      {collection && <CollectionDetail key={collection.id} {...props} collection={collection} />}
    </Modal>
  )
}

function CollectionDetail({ collection, onClose, onChanged }: DetailProps & { collection: Collection }) {
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)

  const c = collection

  async function doVoid() {
    if (!reason.trim()) { toast.error('Give a reason'); return }
    setBusy(true)
    try {
      const res = await fetch(`/api/finance/collections/${c.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'void', reason }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error ?? 'Could not void')
      toast.success(`${c.reference} voided; its invoices are open again`)
      onChanged()
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not void')
    } finally {
      setBusy(false)
    }
  }

  async function attach(kind: 'customer_payment' | 'wht_certificate') {
    if (!file) return
    setBusy(true)
    try {
      await uploadSalesDocument(file, { collection_id: c.id }, kind)
      toast.success('File attached')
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
        <div className="flex items-center gap-2">
          {c.status === 'void'
            ? <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-400">Void</span>
            : <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-700">Recorded</span>}
          <span className="text-sm text-slate-600">{c.customer?.name}</span>
        </div>
        <div className="divide-y divide-slate-100">
          <Row label="Received">{format(new Date(c.received_date), 'd MMM yyyy')}</Row>
          <Row label="Amount received">{formatMoney(c.amount)}</Row>
          {Number(c.wht_amount) > 0 && <Row label="Withheld">{formatMoney(c.wht_amount)} · cert. {c.wht_certificate_number}</Row>}
          <Row label="Method">{COLLECTION_METHOD_LABELS[c.method]}{c.bank_account?.name ? ` · ${c.bank_account.name}` : ''}</Row>
          {c.transaction_ref && <Row label="Reference">{c.transaction_ref}</Row>}
          {c.status === 'active' && collectionUnallocated(c) > 0 && (
            <Row label="Not applied (advance)"><span className="text-amber-700">{formatMoney(collectionUnallocated(c))}</span></Row>
          )}
        </div>
        {c.notes && <p className="text-sm text-slate-600">{c.notes}</p>}
        {c.status === 'void' && c.void_reason && (
          <p className="text-xs text-slate-500 bg-slate-50 rounded-lg px-3 py-2">Voided: {c.void_reason}</p>
        )}
        {!!c.allocations?.length && (
          <div>
            <h4 className="text-xs font-semibold text-slate-500 uppercase mb-1">Applied to</h4>
            <ul className="text-sm space-y-0.5">
              {c.allocations.map((a, i) => (
                <li key={i} className="flex justify-between"><span>{a.invoice?.invoice_number}</span><span>{formatMoney(a.amount)}</span></li>
              ))}
            </ul>
          </div>
        )}
        <div>
          <h4 className="text-xs font-semibold text-slate-500 uppercase mb-1">Files</h4>
          <DocumentList docs={c.documents} />
          {c.status === 'active' && (
            <div className="flex flex-wrap items-end gap-2 mt-2">
              <div className="flex-1 min-w-40"><FilePicker file={file} onChange={setFile} hint="Add a file" /></div>
              <Button size="sm" variant="outline" onClick={() => attach('customer_payment')} disabled={!file || busy}>As payment proof</Button>
              <Button size="sm" variant="outline" onClick={() => attach('wht_certificate')} disabled={!file || busy}>As WHT certificate</Button>
            </div>
          )}
        </div>
        {c.status === 'active' && (
          voiding ? (
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <Input label="Why void it?" value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. recorded twice, cheque bounced" />
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setVoiding(false)}>Back</Button>
                <Button variant="destructive" size="sm" onClick={doVoid} disabled={busy}>Void collection</Button>
              </div>
            </div>
          ) : (
            <div className="flex justify-between items-center border-t border-slate-100 pt-3">
              <span className="text-xs text-slate-400">Voiding releases the invoices it settled.</span>
              <Button variant="outline" size="sm" onClick={() => setVoiding(true)}>Void</Button>
            </div>
          )
        )}
      </div>
  )
}
