'use client'

import { useState, useEffect, useCallback } from 'react'
import { format } from 'date-fns'
import { toast } from 'sonner'
import {
  CheckCircle2, XCircle, HelpCircle, Banknote, BookCheck, Ban,
  Upload, FileText, ExternalLink, Clock, AlertTriangle, HardDrive, Receipt, FilePen, Pencil, Trash2,
  MessageSquareReply,
} from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { Button } from '@/components/ui/button'
import { Input, Textarea, Select } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { StatusBadge, ReceiptBadge, DeclarationBadge, formatMoney } from '@/components/finance/shared'
import { DeclarationModal } from '@/components/finance/DeclarationModal'
import {
  DOCUMENT_KIND_LABELS, PAYMENT_METHOD_LABELS, PAYMENT_CATEGORY_LABELS, canApproveRoute,
  type PaymentRequest, type PaymentDocument, type PaymentEvent,
  type DocumentKind, type PaymentMethod, type SupplierReceipt, type PaymentDeclaration,
} from '@/types/finance'

const SETTLEMENT_KINDS: DocumentKind[] = ['receipt', 'invoice', 'bpv', 'bank_advice', 'bank_screenshot']
const FINANCE_ROLES = ['finance', 'finance_manager', 'admin']

interface Props {
  requestId: string | null
  currentUser: { id: string; role: string }
  projects: { id: string; name: string }[]
  onClose: () => void
  onUpdated: (pr: PaymentRequest) => void
  /** Active bank / cash accounts, for "Paid from" */
  bankAccounts?: { id: string; name: string; kind: string }[]
}

type Mode = null | 'reject' | 'clarify' | 'pay' | 'reply'

export function PaymentDetailModal({ requestId, currentUser, projects, onClose, onUpdated, bankAccounts = [] }: Props) {
  const [detail, setDetail] = useState<PaymentRequest | null>(null)
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<Mode>(null)

  // Action inputs
  const [reason, setReason] = useState('')
  const [bpv, setBpv] = useState('')
  const [bankAdvice, setBankAdvice] = useState('')
  const [payMethod, setPayMethod] = useState<PaymentMethod | ''>('')
  const [whtReceipt, setWhtReceipt] = useState('')
  const [txRef, setTxRef] = useState('')
  const [payBank, setPayBank] = useState('')
  const [declareOpen, setDeclareOpen] = useState(false)

  // Document upload
  const [file, setFile] = useState<File | null>(null)
  const [docKind, setDocKind] = useState<DocumentKind>('receipt')
  const [uploading, setUploading] = useState(false)

  // Refresh after an action (called from event handlers, not an effect).
  const refresh = useCallback(async (id: string) => {
    const res = await fetch(`/api/finance/payment-requests/${id}`)
    if (res.ok) setDetail(await res.json())
    else toast.error('Failed to load request')
  }, [])

  // Load when the selected request changes. setState only inside .then.
  useEffect(() => {
    if (!requestId) return
    let cancelled = false
    fetch(`/api/finance/payment-requests/${requestId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('load'))))
      .then((d) => {
        if (cancelled) return
        setDetail(d)
        setMode(null); setReason(''); setBpv(''); setBankAdvice(''); setPayMethod(''); setFile(null); setDocKind('receipt')
        setWhtReceipt(''); setTxRef('')
      })
      .catch(() => { if (!cancelled) toast.error('Failed to load request') })
    return () => { cancelled = true }
  }, [requestId])

  const documents = (detail?.documents ?? []) as PaymentDocument[]
  const events = (detail?.events ?? []) as PaymentEvent[]
  const receipts = (detail?.receipts ?? []) as SupplierReceipt[]
  const declarations = (detail?.declarations ?? []) as PaymentDeclaration[]
  const hasSettlementDoc = documents.some((d) => SETTLEMENT_KINDS.includes(d.kind))

  if (!requestId) return null

  const canApprove = ['finance', 'finance_manager', 'admin'].includes(currentUser.role)
  const isApproverForThis = detail
    ? canApproveRoute(currentUser.role, detail.current_approver_role)
    : false
  const isRequester = detail?.requester_id === currentUser.id

  const showApprove = detail && ['submitted', 'clarification'].includes(detail.status) && isApproverForThis && !isRequester
  const showClarify = detail && detail.status === 'submitted' && isApproverForThis && !isRequester
  const showPay = detail && ['approved', 'processing'].includes(detail.status) && canApprove && detail.approved_by !== currentUser.id
  const showPost = detail && detail.status === 'paid' && canApprove
  const canAddReceipts = detail && (isRequester || FINANCE_ROLES.includes(currentUser.role))
    && ['approved', 'processing', 'paid', 'posted'].includes(detail.status)
  // Receipts lock once posted to the books; after that only the finance manager or GM can correct them.
  const canEditReceipts = !!detail && (isRequester || FINANCE_ROLES.includes(currentUser.role))
    && (detail.status !== 'posted' || ['finance_manager', 'admin'].includes(currentUser.role))
  const wht = Number(detail?.wht_amount ?? 0)
  const showCancel = detail && ['draft', 'submitted', 'clarification'].includes(detail.status) && (isRequester || currentUser.role === 'admin')
  const showReply = detail?.status === 'clarification' && isRequester
  // The question being answered: the latest clarify event.
  const clarifyEvent = [...events].reverse().find((e) => e.action === 'clarify')

  async function runAction(action: string, extra: Record<string, unknown> = {}) {
    if (!detail) return
    setBusy(true)
    try {
      const res = await fetch(`/api/finance/payment-requests/${detail.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Action failed')
      onUpdated(data as PaymentRequest)
      setMode(null); setReason(''); setBpv(''); setBankAdvice(''); setPayMethod(''); setWhtReceipt(''); setTxRef('')
      await refresh(detail.id) // refresh events + status
      toast.success('Done')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed')
    } finally {
      setBusy(false)
    }
  }

  function confirmReject() {
    if (!reason.trim()) { toast.error('Please give a reason'); return }
    runAction('reject', { reason })
  }
  function confirmClarify() {
    if (!reason.trim()) { toast.error('Please say what is needed'); return }
    runAction('clarify', { reason })
  }
  function confirmReply() {
    if (!reason.trim()) { toast.error('Write your answer'); return }
    runAction('reply', { reason })
  }
  // A bank transfer or cheque must name the account, unless there is only one bank.
  const banksOnly = bankAccounts.filter((b) => b.kind !== 'cash')
  const payVia = payMethod || detail?.payment_method || (txRef.trim() ? 'bank_transfer' : null)
  const bankRequired = banksOnly.length > 1 && (payVia === 'bank_transfer' || payVia === 'check')

  function confirmPay() {
    if (detail?.requires_check && !bpv.trim()) { toast.error('A BPV / check number is required'); return }
    if (wht > 0 && !whtReceipt.trim()) { toast.error('Enter the withholding receipt number'); return }
    if (bankRequired && !payBank) { toast.error('Choose the bank account it was paid from'); return }
    runAction('pay', {
      bank_account_id: payBank || null,
      bpv_number: bpv || null, bank_advice_ref: bankAdvice || null, payment_method: payMethod || null,
      wht_receipt_number: whtReceipt || null, transaction_ref: txRef || null,
    })
  }

  async function uploadDoc() {
    if (!detail || !file) return
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('request_id', detail.id)
      const up = await fetch('/api/finance/payment-requests/upload', { method: 'POST', body: fd })
      if (!up.ok) throw new Error('Upload failed')
      const { path, mime_type } = await up.json()
      const att = await fetch(`/api/finance/payment-requests/${detail.id}/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: docKind, url: path, file_name: file.name, mime_type }),
      })
      if (!att.ok) { const b = await att.json().catch(() => ({})); throw new Error(b?.error ?? 'Attach failed') }
      setFile(null)
      await refresh(detail.id)
      toast.success('Document attached')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to attach document')
    } finally {
      setUploading(false)
    }
  }

  return (
    <Modal open={!!requestId} onClose={onClose} title={detail?.reference ?? 'Payment request'} size="lg">
      {!detail || detail.id !== requestId ? (
        <div className="p-8 text-center text-sm text-slate-400">Loading…</div>
      ) : (
        <div className="p-5 space-y-5">
          {/* Summary */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-2xl font-bold text-slate-900">{formatMoney(detail.amount, detail.currency)}</span>
                <StatusBadge status={detail.status} />
                {detail.requires_check && (
                  <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium">
                    <AlertTriangle className="w-3 h-3" /> Check required
                  </span>
                )}
                {['paid', 'posted'].includes(detail.status) && <ReceiptBadge status={detail.receipt_status} />}
                {detail.source_channel === 'telegram' && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-sky-100 text-sky-700 font-medium">via Telegram</span>
                )}
              </div>
              <p className="text-sm text-slate-600 mt-1">{detail.purpose}</p>
            </div>
          </div>

          {/* Meta grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2 text-xs">
            <Meta label="Requested by" value={detail.requester?.name} />
            <Meta label="Category" value={PAYMENT_CATEGORY_LABELS[detail.category] ?? detail.category} />
            <Meta label="Project" value={detail.project?.name ?? '—'} />
            <Meta label="Cost center" value={detail.cost_center ? `${detail.cost_center.code}` : '—'} />
            <Meta label="Account" value={detail.coa_code ?? '—'} />
            <Meta label="Vendor" value={detail.vendor?.name ?? '—'} />
            <Meta label="Method" value={detail.payment_method ? PAYMENT_METHOD_LABELS[detail.payment_method] : '—'} />
            <Meta label="Approver role" value={detail.current_approver_role ?? '—'} />
            {detail.approver?.name && <Meta label="Approved by" value={detail.approver.name} />}
            {detail.payer?.name && <Meta label="Paid by" value={detail.payer.name} />}
            {detail.bpv_number && <Meta label="BPV #" value={detail.bpv_number} />}
            {detail.bank_advice_ref && <Meta label="Bank advice" value={detail.bank_advice_ref} />}
            {detail.transaction_ref && <Meta label="Bank transfer ref" value={detail.transaction_ref} />}
            {detail.details?.destination && (
              <Meta label="Trip" value={`${detail.details.traveller ?? ''} → ${detail.details.destination} · ${detail.details.from} – ${detail.details.to} (${detail.details.days} days)`} />
            )}
            {detail.bank_account_id && (
              <Meta label="Paid from" value={bankAccounts.find((b) => b.id === detail.bank_account_id)?.name ?? '—'} />
            )}
          </div>

          {/* Tax */}
          {(detail.supply_type || Number(detail.vat_amount) > 0) && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs bg-slate-50 rounded-lg px-3 py-2.5">
              <Meta label="Supply" value={detail.supply_type ?? '—'} />
              <Meta label="VAT" value={formatMoney(Number(detail.vat_amount ?? 0), detail.currency)} />
              <Meta label="Withholding 3%" value={formatMoney(wht, detail.currency)} />
              <Meta label="Net to supplier" value={formatMoney(Number(detail.net_payable ?? detail.amount), detail.currency)} />
              {detail.wht_receipt_number && <Meta label="WHT receipt #" value={detail.wht_receipt_number} />}
            </div>
          )}

          {detail.rejected_reason && detail.status === 'rejected' && (
            <div className="text-xs bg-red-50 text-red-700 rounded-lg px-3 py-2">
              <strong>Rejected:</strong> {detail.rejected_reason}
            </div>
          )}

          {detail.status === 'clarification' && (
            <div className="text-xs bg-orange-50 text-orange-800 rounded-lg px-3 py-2 space-y-1">
              <p>
                <strong>Clarification requested{clarifyEvent?.actor?.name ? ` by ${clarifyEvent.actor.name}` : ''}:</strong>{' '}
                {clarifyEvent?.note ?? 'More information is needed.'}
              </p>
              {showReply && (
                <p className="text-orange-700">Attach any supporting document below, then press <strong>Reply</strong> to send your answer.</p>
              )}
            </div>
          )}

          {/* Documents */}
          <section>
            <h3 className="text-sm font-semibold text-slate-900 mb-2">Documents</h3>
            <div className="space-y-1.5">
              {documents.length === 0 && <p className="text-xs text-slate-400">No documents attached yet.</p>}
              {documents.map((d) => (
                <a
                  key={d.id}
                  href={d.signed_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cn('flex items-center gap-2 px-3 py-2 rounded-lg border text-xs transition-colors',
                    d.signed_url ? 'border-slate-200 hover:bg-slate-50' : 'border-slate-100 pointer-events-none opacity-60')}
                >
                  <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="flex-1 min-w-0 truncate font-medium text-slate-700">{d.file_name}</span>
                  <span className="px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500">{DOCUMENT_KIND_LABELS[d.kind]}</span>
                  <DriveMark doc={d} />
                  <ExternalLink className="w-3 h-3 text-slate-400" />
                </a>
              ))}
            </div>

            {/* Upload */}
            <div className="mt-3 flex flex-col sm:flex-row gap-2 sm:items-end">
              {file ? (
                <div className="flex-1 flex items-center gap-2 px-3 py-2 bg-blue-50 border border-blue-200 rounded-lg">
                  <FileText className="w-4 h-4 text-blue-500 shrink-0" />
                  <span className="flex-1 min-w-0 text-xs font-medium text-blue-800 truncate">{file.name}</span>
                  <button onClick={() => setFile(null)} className="text-xs text-blue-500">Remove</button>
                </div>
              ) : (
                <label className="flex-1 flex items-center gap-2 px-3 py-2 border-2 border-dashed border-slate-200 rounded-lg cursor-pointer hover:border-blue-300 text-xs text-slate-400">
                  <Upload className="w-4 h-4 shrink-0" /> Attach a document
                  <input type="file" className="hidden" accept=".pdf,.doc,.docx,image/*"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) setFile(f) }} />
                </label>
              )}
              <select
                value={docKind}
                onChange={(e) => setDocKind(e.target.value as DocumentKind)}
                className="px-3 py-2 border border-slate-200 rounded-lg text-xs bg-white"
              >
                {Object.entries(DOCUMENT_KIND_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <Button size="sm" variant="outline" onClick={uploadDoc} disabled={!file || uploading}>
                {uploading ? 'Uploading…' : 'Attach'}
              </Button>
            </div>
          </section>

          {/* Receipts and declarations */}
          {(canAddReceipts || receipts.length > 0 || declarations.length > 0) && (
            <ReceiptsSection
              requestId={detail.id}
              receipts={receipts}
              declarations={declarations}
              canAdd={!!canAddReceipts}
              canEdit={canEditReceipts}
              defaultSupplier={detail.vendor?.name ?? ''}
              defaultTin={detail.vendor?.tin ?? ''}
              onChanged={() => refresh(detail.id)}
              onDeclare={() => setDeclareOpen(true)}
            />
          )}

          {/* Action inputs */}
          {mode === 'reject' && (
            <ReasonBox label="Reason for rejection" value={reason} onChange={setReason} onCancel={() => setMode(null)} onConfirm={confirmReject} busy={busy} confirmLabel="Confirm rejection" />
          )}
          {mode === 'clarify' && (
            <ReasonBox label="What clarification is needed?" value={reason} onChange={setReason} onCancel={() => setMode(null)} onConfirm={confirmClarify} busy={busy} confirmLabel="Request clarification" />
          )}
          {mode === 'reply' && (
            <ReasonBox label="Your answer" value={reason} onChange={setReason} onCancel={() => setMode(null)} onConfirm={confirmReply} busy={busy} confirmLabel="Send answer" />
          )}
          {mode === 'pay' && (
            <div className="space-y-3 bg-slate-50 rounded-lg p-4">
              {!hasSettlementDoc && (
                <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  Attach a receipt, invoice, BPV, bank advice or bank transfer screenshot above before marking as paid.
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input label={`BPV / check number${detail.requires_check ? ' *' : ''}`} value={bpv} onChange={(e) => setBpv(e.target.value)} placeholder="BPV-…" />
                <Input label="Bank advice ref" value={bankAdvice} onChange={(e) => setBankAdvice(e.target.value)} placeholder="Optional" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input label="Bank transfer reference" value={txRef} onChange={(e) => setTxRef(e.target.value)} placeholder="FT… from the screenshot" />
                {wht > 0 && (
                  <Input label={`Withholding receipt # (${formatMoney(wht)}) *`} value={whtReceipt} onChange={(e) => setWhtReceipt(e.target.value)} />
                )}
              </div>
              {wht > 0 && (
                <p className="text-xs text-slate-500">Pay the supplier {formatMoney(Number(detail.net_payable ?? detail.amount))} and issue a withholding receipt for {formatMoney(wht)}.</p>
              )}
              <Select label="Payment method" value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod | '')}>
                <option value="">— Keep as is —</option>
                {Object.entries(PAYMENT_METHOD_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
              {bankAccounts.length > 0 && (
                <Select label={`Paid from${bankRequired ? ' *' : ''}`} value={payBank} onChange={(e) => setPayBank(e.target.value)}>
                  <option value="">{banksOnly.length === 1 ? `— ${banksOnly[0].name} (only bank) —` : '— Choose —'}</option>
                  {bankAccounts.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              )}
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => setMode(null)}>Cancel</Button>
                <Button size="sm" onClick={confirmPay} disabled={busy}>Confirm payment</Button>
              </div>
            </div>
          )}

          {/* Action buttons */}
          {!mode && (
            <div className="flex flex-wrap gap-2">
              {showReply && (
                <Button size="sm" onClick={() => setMode('reply')} disabled={busy}>
                  <MessageSquareReply className="w-4 h-4" /> Reply
                </Button>
              )}
              {showApprove && (
                <Button size="sm" onClick={() => runAction('approve')} disabled={busy}>
                  <CheckCircle2 className="w-4 h-4" /> Approve
                </Button>
              )}
              {showClarify && (
                <Button size="sm" variant="outline" onClick={() => setMode('clarify')} disabled={busy}>
                  <HelpCircle className="w-4 h-4" /> Clarify
                </Button>
              )}
              {showApprove && (
                <Button size="sm" variant="destructive" onClick={() => setMode('reject')} disabled={busy}>
                  <XCircle className="w-4 h-4" /> Reject
                </Button>
              )}
              {showPay && (
                <Button size="sm" onClick={() => setMode('pay')} disabled={busy}>
                  <Banknote className="w-4 h-4" /> Mark paid
                </Button>
              )}
              {showPost && (
                <Button size="sm" onClick={() => runAction('post')} disabled={busy}>
                  <BookCheck className="w-4 h-4" /> Post to books
                </Button>
              )}
              {showCancel && (
                <Button size="sm" variant="ghost" onClick={() => { if (confirm('Cancel this payment request?')) runAction('cancel') }} disabled={busy}>
                  <Ban className="w-4 h-4" /> Cancel
                </Button>
              )}
            </div>
          )}

          {/* Timeline */}
          <section>
            <h3 className="text-sm font-semibold text-slate-900 mb-2">Audit trail</h3>
            <ol className="space-y-2">
              {events.map((ev) => (
                <li key={ev.id} className="flex gap-2 text-xs">
                  <Clock className="w-3.5 h-3.5 text-slate-300 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-slate-700">
                      <span className="font-medium capitalize">{ev.action}</span>
                      {ev.actor?.name ? <span className="text-slate-500"> by {ev.actor.name}</span> : null}
                      {ev.to_status ? <span className="text-slate-400"> → {ev.to_status}</span> : null}
                    </p>
                    {ev.note && <p className="text-slate-500">{ev.note}</p>}
                    <p className="text-slate-300">{format(new Date(ev.created_at), 'MMM d, yyyy HH:mm')}</p>
                  </div>
                </li>
              ))}
              {events.length === 0 && <p className="text-xs text-slate-400">No events yet.</p>}
            </ol>
          </section>
        </div>
      )}
      {detail && (
        <DeclarationModal
          open={declareOpen}
          onClose={() => setDeclareOpen(false)}
          onCreated={() => refresh(detail.id)}
          projects={projects}
          paymentRequest={{ id: detail.id, reference: detail.reference, project_id: detail.project_id }}
        />
      )}
    </Modal>
  )
}

function DriveMark({ doc }: { doc: PaymentDocument }) {
  if (doc.drive_status === 'filed' && doc.drive_url) {
    return (
      <span
        role="link"
        title="Open the copy in Google Drive"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); window.open(doc.drive_url!, '_blank', 'noopener') }}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-green-50 text-green-700 cursor-pointer pointer-events-auto"
      >
        <HardDrive className="w-3 h-3" /> Drive
      </span>
    )
  }
  if (doc.drive_status === 'failed') {
    return <span title={doc.drive_error ?? ''} className="px-1.5 py-0.5 rounded-full bg-red-50 text-red-600">Drive failed</span>
  }
  if (doc.drive_status === 'pending') {
    return <span className="px-1.5 py-0.5 rounded-full bg-slate-50 text-slate-400">Drive pending</span>
  }
  return null
}

function ReceiptsSection({ requestId, receipts, declarations, canAdd, canEdit, defaultSupplier, defaultTin, onChanged, onDeclare }: {
  requestId: string
  receipts: SupplierReceipt[]
  declarations: PaymentDeclaration[]
  canAdd: boolean
  canEdit: boolean
  defaultSupplier: string
  defaultTin: string
  onChanged: () => void
  onDeclare: () => void
}) {
  const [open, setOpen] = useState(false)
  const [supplier, setSupplier] = useState(defaultSupplier)
  const [tin, setTin] = useState(defaultTin)
  const [number, setNumber] = useState('')
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [base, setBase] = useState('')
  const [vat, setVat] = useState('')
  const [busy, setBusy] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)

  function startAdd() {
    setEditingId(null); setSupplier(defaultSupplier); setTin(defaultTin); setNumber('')
    setDate(new Date().toISOString().slice(0, 10)); setBase(''); setVat(''); setOpen(true)
  }
  function startEdit(r: SupplierReceipt) {
    setEditingId(r.id); setSupplier(r.supplier_name); setTin(r.supplier_tin ?? ''); setNumber(r.receipt_number)
    setDate(r.receipt_date); setBase(String(r.amount_before_vat)); setVat(String(r.vat_amount)); setOpen(true)
  }
  async function remove(r: SupplierReceipt) {
    if (!confirm(`Delete receipt ${r.receipt_number} from ${r.supplier_name}? This is recorded in the audit trail.`)) return
    setBusy(true)
    try {
      const res = await fetch(`/api/finance/payment-requests/${requestId}/receipts/${r.id}`, { method: 'DELETE' })
      const b = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(b?.error ?? 'Failed to delete receipt')
      onChanged()
      toast.success('Receipt deleted')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete receipt')
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (!supplier.trim() || !number.trim() || !date) { toast.error('Supplier, receipt number and date are required'); return }
    setBusy(true)
    try {
      const res = await fetch(`/api/finance/payment-requests/${requestId}/receipts${editingId ? `/${editingId}` : ''}`, {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplier_name: supplier, supplier_tin: tin || null, receipt_number: number,
          receipt_date: date, amount_before_vat: Number(base) || 0, vat_amount: Number(vat) || 0,
        }),
      })
      const b = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(b?.error ?? 'Failed to save receipt')
      setOpen(false); setNumber(''); setBase(''); setVat('')
      onChanged()
      toast.success(editingId ? 'Receipt updated' : 'Receipt recorded')
      setEditingId(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save receipt')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-semibold text-slate-900">Receipts</h3>
        {canAdd && !open && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={startAdd}><Receipt className="w-4 h-4" /> Add receipt</Button>
            <Button size="sm" variant="ghost" onClick={onDeclare}><FilePen className="w-4 h-4" /> No receipt</Button>
          </div>
        )}
      </div>
      <div className="space-y-1.5">
        {receipts.length === 0 && declarations.length === 0 && (
          <p className="text-xs text-slate-400">No supplier receipt recorded yet. Attach the receipt photo above, then record its number and amounts here.</p>
        )}
        {receipts.map((r) => (
          <div key={r.id} className="flex items-center gap-3 px-3 py-2 rounded-lg border border-slate-200 text-xs">
            <Receipt className="w-4 h-4 text-slate-400 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="font-medium text-slate-700 truncate">{r.supplier_name} · #{r.receipt_number}</p>
              <p className="text-slate-400">{r.receipt_date}{r.supplier_tin ? ` · TIN ${r.supplier_tin}` : ''} · VAT {formatMoney(Number(r.vat_amount))}</p>
            </div>
            <span className="font-semibold text-slate-700">{formatMoney(Number(r.total))}</span>
            {canEdit && (
              <span className="flex gap-1">
                <button type="button" title="Edit receipt" onClick={() => startEdit(r)} disabled={busy}
                  className="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-700"><Pencil className="w-3.5 h-3.5" /></button>
                <button type="button" title="Delete receipt" onClick={() => remove(r)} disabled={busy}
                  className="p-1 rounded hover:bg-red-50 text-slate-400 hover:text-red-600"><Trash2 className="w-3.5 h-3.5" /></button>
              </span>
            )}
          </div>
        ))}
        {declarations.map((d) => (
          <div key={d.id} className="flex items-center gap-3 px-3 py-2 rounded-lg border border-slate-200 text-xs">
            <FilePen className="w-4 h-4 text-slate-400 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="font-medium text-slate-700 truncate">{d.reference} · {d.payee_name}</p>
              <p className="text-slate-400 truncate">{d.payment_date} · {d.reason}</p>
            </div>
            <DeclarationBadge status={d.status} />
            <span className="font-semibold text-slate-700">{formatMoney(Number(d.amount))}</span>
          </div>
        ))}
      </div>
      {open && (
        <div className="mt-3 space-y-3 bg-slate-50 rounded-lg p-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input label="Supplier *" value={supplier} onChange={(e) => setSupplier(e.target.value)} />
            <Input label="Supplier TIN" value={tin} onChange={(e) => setTin(e.target.value)} />
            <Input label="Receipt number *" value={number} onChange={(e) => setNumber(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input label="Receipt date *" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            <Input label="Amount before VAT" type="number" min="0" step="0.01" value={base} onChange={(e) => setBase(e.target.value)} />
            <Input label="VAT" type="number" min="0" step="0.01" value={vat} onChange={(e) => setVat(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => { setOpen(false); setEditingId(null) }}>Cancel</Button>
            <Button size="sm" onClick={save} disabled={busy}>{editingId ? 'Save changes' : 'Save receipt'}</Button>
          </div>
        </div>
      )}
    </section>
  )
}

function Meta({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <p className="text-slate-400">{label}</p>
      <p className="text-slate-700 font-medium capitalize truncate">{value ?? '—'}</p>
    </div>
  )
}

function ReasonBox({ label, value, onChange, onCancel, onConfirm, busy, confirmLabel }: {
  label: string; value: string; onChange: (v: string) => void
  onCancel: () => void; onConfirm: () => void; busy: boolean; confirmLabel: string
}) {
  return (
    <div className="space-y-2 bg-slate-50 rounded-lg p-4">
      <Textarea label={label} rows={2} value={value} onChange={(e) => onChange(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button size="sm" onClick={onConfirm} disabled={busy}>{confirmLabel}</Button>
      </div>
    </div>
  )
}
