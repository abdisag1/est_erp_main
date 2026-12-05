'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Upload, FileText } from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { Input, Textarea, Select } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { formatMoney } from '@/components/finance/shared'
import {
  DECLARATION_REASON_LABELS, DEFAULT_TAX_SETTINGS,
  type DeclarationReason, type PaymentDeclaration,
} from '@/types/finance'

interface Props {
  open: boolean
  onClose: () => void
  onCreated: (d: PaymentDeclaration) => void
  projects: { id: string; name: string }[]
  /** When declaring against a specific payment request */
  paymentRequest?: { id: string; reference: string | null; project_id: string | null } | null
}

const LIMIT = DEFAULT_TAX_SETTINGS.declaration_limit

export function DeclarationModal({ open, onClose, onCreated, projects, paymentRequest }: Props) {
  const today = new Date().toISOString().slice(0, 10)
  const [amount, setAmount] = useState('')
  const [paymentDate, setPaymentDate] = useState(today)
  const [payeeName, setPayeeName] = useState('')
  const [payeePhone, setPayeePhone] = useState('')
  const [place, setPlace] = useState('')
  const [projectId, setProjectId] = useState(paymentRequest?.project_id ?? '')
  const [category, setCategory] = useState<DeclarationReason>('casual_labour')
  const [reason, setReason] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)

  const amountNum = Number(amount)
  const overLimit = amountNum > LIMIT

  function reset() {
    setAmount(''); setPaymentDate(today); setPayeeName(''); setPayeePhone(''); setPlace('')
    setProjectId(paymentRequest?.project_id ?? ''); setCategory('casual_labour'); setReason(''); setFile(null)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!amountNum || amountNum <= 0) { toast.error('Enter the amount paid'); return }
    if (overLimit) { toast.error(`Payments without a receipt are limited to ${formatMoney(LIMIT)}`); return }
    if (!payeeName.trim()) { toast.error('Who was paid?'); return }
    if (!reason.trim()) { toast.error('Explain why there is no receipt'); return }
    setBusy(true)
    try {
      let evidence: { path: string; name: string } | null = null
      if (file) {
        const fd = new FormData()
        fd.append('file', file)
        fd.append('request_id', paymentRequest?.id ?? 'declarations')
        const up = await fetch('/api/finance/payment-requests/upload', { method: 'POST', body: fd })
        if (!up.ok) { const b = await up.json().catch(() => ({})); throw new Error(b?.error ?? 'Photo upload failed') }
        const u = await up.json()
        evidence = { path: u.path, name: u.name }
      }
      const res = await fetch('/api/finance/declarations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_request_id: paymentRequest?.id ?? null,
          project_id: projectId || null,
          payment_date: paymentDate,
          amount: amountNum,
          payee_name: payeeName,
          payee_phone: payeePhone || null,
          place: place || null,
          reason_category: category,
          reason,
          evidence_path: evidence?.path ?? null,
          evidence_name: evidence?.name ?? null,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Failed to submit declaration')
      onCreated(data as PaymentDeclaration)
      toast.success(`Declaration ${data.reference} submitted`)
      reset()
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to submit declaration')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Declare a payment without a receipt" size="lg">
      <form onSubmit={submit} className="p-5 space-y-4">
        <p className="text-xs text-slate-500 bg-slate-50 rounded-lg px-3 py-2">
          For small payments where the payee cannot give a receipt (casual labour, local transport, site fees).
          Limit {formatMoney(LIMIT)} per payment. The project lead approves first, then finance.
          {paymentRequest?.reference ? <> Linked to <strong>{paymentRequest.reference}</strong>.</> : null}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Input label="Amount paid (ETB) *" type="number" min="0" step="0.01" value={amount}
              onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            {overLimit && (
              <p className="text-xs text-red-600 mt-1">Over the {formatMoney(LIMIT)} limit: this needs a receipt or a GM-approved memo.</p>
            )}
          </div>
          <Input label="Date paid *" type="date" value={paymentDate} max={today} onChange={(e) => setPaymentDate(e.target.value)} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Paid to (name) *" value={payeeName} onChange={(e) => setPayeeName(e.target.value)} />
          <Input label="Payee phone" value={payeePhone} onChange={(e) => setPayeePhone(e.target.value)} placeholder="Optional" />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={!!paymentRequest?.project_id}>
            <option value="">— Not project related —</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Input label="Place" value={place} onChange={(e) => setPlace(e.target.value)} placeholder="Site or town" />
        </div>

        <Select label="Type of payment *" value={category} onChange={(e) => setCategory(e.target.value as DeclarationReason)}>
          {Object.entries(DECLARATION_REASON_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>

        <Textarea label="Reason and why there is no receipt *" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Photo or signed note (optional)</label>
          <label className="flex items-center gap-2 px-3 py-2.5 border-2 border-dashed border-slate-200 rounded-lg cursor-pointer hover:border-blue-300 text-xs text-slate-500">
            {file ? <FileText className="w-4 h-4 text-blue-500" /> : <Upload className="w-4 h-4 text-slate-400" />}
            <span className="truncate">{file ? file.name : 'Photo of the payee signature, site or goods'}</span>
            <input type="file" className="hidden" accept=".pdf,image/*"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) setFile(f) }} />
          </label>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || overLimit}>{busy ? 'Submitting…' : 'Submit declaration'}</Button>
        </div>
      </form>
    </Modal>
  )
}
