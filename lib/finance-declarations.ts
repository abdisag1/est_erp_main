/**
 * Payment declarations (payments made without a supplier receipt) and
 * supplier receipts matched against payments.
 *
 * Shared by the web routes and, later, the Telegram bot. Writes use the
 * service-role client; the approval rules live here:
 *   submitted ──lead_approve──▶ lead_approved ──accept──▶ accepted
 *        └──────────────reject (either stage)──────────────▶ rejected
 * - lead_approve: the project lead, or the declarer's line manager (admin may stand in)
 * - accept: finance, finance manager or admin
 * - nobody approves their own declaration, and the finance acceptor must be a
 *   different person from the lead approver
 * The ETB 3,000 limit, reference number and split flag are enforced in the DB.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { financeAdminClient, notifyInApp, formatETB } from '@/lib/finance-actions'
import { PAYMENT_BUCKET } from '@/lib/finance-storage'
import { scheduleRegisterSync, scheduleRegisterSyncForRequest } from '@/lib/finance-sheets'
import type { DeclarationReason, PaymentDeclaration } from '@/types/finance'
import { sendDeclarationForActionTelegram, sendStatusUpdateTelegram } from '@/lib/telegram/notify'

export const DECLARATION_REASONS: DeclarationReason[] = [
  'casual_labour', 'local_transport', 'site_fee', 'loading', 'other',
]
export const FINANCE_ROLES = ['finance', 'finance_manager', 'admin']

export const DECLARATION_SELECT = `*,
  declarer:profiles!payment_declarations_declared_by_fkey(id, name, line_manager_id),
  project:projects(id, name, lead_id)`

type Result<T> = { ok: true; data: T } | { ok: false; status: number; error: string }
const fail = (status: number, error: string) => ({ ok: false as const, status, error })

// ── Supplier receipts ───────────────────────────────────────────────────────
export interface AddReceiptInput {
  requestId: string
  actorId: string
  supplierName: string
  supplierTin?: string | null
  receiptNumber: string
  receiptDate: string
  amountBeforeVat: number
  vatAmount?: number
  documentId?: string | null
}

export async function addSupplierReceipt(input: AddReceiptInput): Promise<Result<unknown>> {
  const admin = financeAdminClient()
  const { data, error } = await admin.from('supplier_receipts').insert({
    payment_request_id: input.requestId,
    supplier_name: input.supplierName.trim(),
    supplier_tin: input.supplierTin?.trim() || null,
    receipt_number: input.receiptNumber.trim(),
    receipt_date: input.receiptDate,
    amount_before_vat: input.amountBeforeVat,
    vat_amount: input.vatAmount ?? 0,
    document_id: input.documentId ?? null,
    created_by: input.actorId,
  }).select('*').single()

  if (error) {
    if (error.code === '23505') {
      return fail(409, `Receipt ${input.receiptNumber} from this supplier is already recorded on another payment.`)
    }
    return fail(400, error.message)
  }
  await admin.from('payment_events').insert({
    payment_request_id: input.requestId,
    actor_id: input.actorId,
    action: 'receipt',
    note: `Supplier receipt ${input.receiptNumber} (${input.supplierName}) recorded`,
  })
  scheduleRegisterSyncForRequest(admin, input.requestId)
  return { ok: true, data }
}

export interface UpdateReceiptInput {
  receiptId: string
  actorId: string
  actorRole: string
  supplierName?: string
  supplierTin?: string | null
  receiptNumber?: string
  receiptDate?: string
  amountBeforeVat?: number
  vatAmount?: number
}

const RECEIPT_FIELDS: [keyof UpdateReceiptInput, string][] = [
  ['supplierName', 'supplier_name'], ['supplierTin', 'supplier_tin'], ['receiptNumber', 'receipt_number'],
  ['receiptDate', 'receipt_date'], ['amountBeforeVat', 'amount_before_vat'], ['vatAmount', 'vat_amount'],
]

/**
 * Who may change a receipt: the requester or finance while the payment is not
 * yet posted to the books; after posting only the finance manager or GM (admin).
 */
async function loadReceiptForChange(receiptId: string, actorId: string, actorRole: string) {
  const admin = financeAdminClient()
  const { data } = await admin.from('supplier_receipts')
    .select('*, payment_request:payment_requests(id, status, requester_id)')
    .eq('id', receiptId).maybeSingle()
  if (!data) return { error: fail(404, 'Receipt not found') }
  const pr = (data as { payment_request: { id: string; status: string; requester_id: string } | null }).payment_request
  if (!pr) return { error: fail(404, 'Payment request not found') }
  const isFinance = FINANCE_ROLES.includes(actorRole)
  if (pr.requester_id !== actorId && !isFinance) {
    return { error: fail(403, 'Only the requester or finance can change receipts') }
  }
  if (pr.status === 'posted' && !['finance_manager', 'admin'].includes(actorRole)) {
    return { error: fail(403, 'This payment is posted to the books. Only the finance manager or GM can change its receipts.') }
  }
  return { admin, receipt: data as Record<string, unknown> & { payment_request_id: string; receipt_number: string; supplier_name: string }, pr }
}

export async function updateSupplierReceipt(input: UpdateReceiptInput): Promise<Result<unknown>> {
  const loaded = await loadReceiptForChange(input.receiptId, input.actorId, input.actorRole)
  if ('error' in loaded) return loaded.error!
  const { admin, receipt } = loaded

  const patch: Record<string, unknown> = {}
  const changes: string[] = []
  for (const [key, col] of RECEIPT_FIELDS) {
    const raw = input[key]
    if (raw === undefined) continue
    const value = typeof raw === 'string' ? (raw.trim() || (col === 'supplier_tin' ? null : raw.trim())) : raw
    const before = receipt[col]
    if (String(before ?? '') === String(value ?? '') || (typeof value === 'number' && Number(before) === value)) continue
    patch[col] = value
    changes.push(`${col.replace(/_/g, ' ')}: ${before ?? '—'} → ${value ?? '—'}`)
  }
  if (!changes.length) return { ok: true, data: receipt }
  if (patch.supplier_name === '' || patch.receipt_number === '') return fail(400, 'Supplier and receipt number cannot be empty')

  const { data, error } = await admin.from('supplier_receipts').update(patch).eq('id', input.receiptId).select('*').single()
  if (error) {
    if (error.code === '23505') return fail(409, 'That receipt number from this supplier is already recorded on another payment.')
    return fail(400, error.message)
  }
  await admin.from('payment_events').insert({
    payment_request_id: receipt.payment_request_id,
    actor_id: input.actorId,
    action: 'receipt_edit',
    note: `Receipt ${receipt.receipt_number} edited: ${changes.join('; ')}`,
  })
  scheduleRegisterSyncForRequest(admin, receipt.payment_request_id)
  return { ok: true, data }
}

export async function deleteSupplierReceipt(receiptId: string, actorId: string, actorRole: string): Promise<Result<null>> {
  const loaded = await loadReceiptForChange(receiptId, actorId, actorRole)
  if ('error' in loaded) return loaded.error!
  const { admin, receipt } = loaded
  const { error } = await admin.from('supplier_receipts').delete().eq('id', receiptId)
  if (error) return fail(400, error.message)
  await admin.from('payment_events').insert({
    payment_request_id: receipt.payment_request_id,
    actor_id: actorId,
    action: 'receipt_delete',
    note: `Receipt ${receipt.receipt_number} (${receipt.supplier_name}, total ${formatETB(Number(receipt.total))}) deleted`,
  })
  scheduleRegisterSyncForRequest(admin, receipt.payment_request_id)
  return { ok: true, data: null }
}

// ── Declarations ────────────────────────────────────────────────────────────
export interface CreateDeclarationInput {
  declaredBy: string
  paymentRequestId?: string | null
  projectId?: string | null
  paymentDate: string
  amount: number
  payeeName: string
  payeePhone?: string | null
  place?: string | null
  reasonCategory: DeclarationReason
  reason: string
  evidencePath?: string | null
  evidenceName?: string | null
}

export async function createDeclaration(input: CreateDeclarationInput): Promise<Result<PaymentDeclaration>> {
  const admin = financeAdminClient()

  let projectId = input.projectId ?? null
  if (input.paymentRequestId) {
    const { data: pr } = await admin.from('payment_requests')
      .select('id, project_id, status').eq('id', input.paymentRequestId).maybeSingle()
    if (!pr) return fail(404, 'Payment request not found')
    projectId = projectId ?? pr.project_id
  }

  const { data, error } = await admin.from('payment_declarations').insert({
    declared_by: input.declaredBy,
    payment_request_id: input.paymentRequestId ?? null,
    project_id: projectId,
    payment_date: input.paymentDate,
    amount: input.amount,
    payee_name: input.payeeName.trim(),
    payee_phone: input.payeePhone?.trim() || null,
    place: input.place?.trim() || null,
    reason_category: input.reasonCategory,
    reason: input.reason.trim(),
    evidence_path: input.evidencePath ?? null,
    evidence_name: input.evidenceName ?? null,
  }).select(DECLARATION_SELECT).single()
  if (error) return fail(400, error.message)

  const dc = data as unknown as PaymentDeclaration & { declarer: { name: string; line_manager_id: string | null } }
  const approver = dc.project?.lead_id ?? dc.declarer?.line_manager_id ?? null
  if (approver && approver !== input.declaredBy) {
    await notifyInApp(admin, [approver], 'Payment declaration to approve',
      `${dc.declarer?.name ?? 'A staff member'} declared ${formatETB(dc.amount)} paid to ${dc.payee_name} without a receipt (${dc.reference})`)
    await telegramDeclaration(admin, [approver], dc, 'lead')
  } else {
    await notifyFinance(admin, dc, 'Payment declaration needs an approver',
      `${dc.reference} has no project lead or line manager to approve it`)
    // The GM may stand in for the lead.
    const { data: admins } = await admin.from('profiles').select('id').eq('role', 'admin').eq('status', 'active')
    await telegramDeclaration(admin, (admins ?? []).map((a) => a.id).filter((id) => id !== input.declaredBy), dc, 'lead')
  }
  scheduleRegisterSync(admin) // Projects tab: declared, awaiting approval
  return { ok: true, data: dc }
}

/** Telegram ids of active, linked users among `userIds`. */
async function telegramIdsOf(admin: SupabaseClient, userIds: string[]): Promise<number[]> {
  if (!userIds.length) return []
  try {
    const { data } = await admin.from('profiles').select('telegram_user_id')
      .in('id', userIds).eq('status', 'active')
    return (data ?? []).map((r) => r.telegram_user_id as number | null).filter((v): v is number => v != null)
  } catch {
    return []
  }
}

/** Best effort: the declaration with Approve/Accept + Reject buttons. */
async function telegramDeclaration(admin: SupabaseClient, userIds: string[], dc: PaymentDeclaration, stage: 'lead' | 'finance') {
  try {
    const chats = await telegramIdsOf(admin, userIds)
    if (chats.length) await sendDeclarationForActionTelegram(chats, dc, stage)
  } catch {
    /* Telegram never blocks a declaration */
  }
}

async function telegramText(admin: SupabaseClient, userIds: string[], text: string) {
  try {
    const chats = await telegramIdsOf(admin, userIds)
    await Promise.all(chats.map((c) => sendStatusUpdateTelegram(c, text)))
  } catch {
    /* best effort */
  }
}

async function notifyFinance(admin: SupabaseClient, dc: PaymentDeclaration, title: string, message: string) {
  const { data } = await admin.from('profiles').select('id')
    .in('role', ['finance', 'finance_manager']).eq('status', 'active')
  await notifyInApp(admin, (data ?? []).map((r) => r.id).filter((id) => id !== dc.declared_by), title, message)
}

export type DeclarationAction = 'lead_approve' | 'accept' | 'reject'

export async function actOnDeclaration(input: {
  id: string
  actorId: string
  actorRole: string
  action: DeclarationAction
  reason?: string | null
}): Promise<Result<PaymentDeclaration>> {
  const admin = financeAdminClient()
  const { data: row } = await admin.from('payment_declarations')
    .select(DECLARATION_SELECT).eq('id', input.id).maybeSingle()
  if (!row) return fail(404, 'Declaration not found')
  const dc = row as unknown as PaymentDeclaration & { declarer: { name: string; line_manager_id: string | null } }

  if (dc.declared_by === input.actorId) return fail(403, 'You cannot approve or reject your own declaration.')

  const isFinance = FINANCE_ROLES.includes(input.actorRole)
  const isLead = dc.project?.lead_id === input.actorId
    || dc.declarer?.line_manager_id === input.actorId
    || input.actorRole === 'admin'
  const now = new Date().toISOString()
  let patch: Record<string, unknown>
  let notice: { to: string[]; title: string; message: string } | null = null

  switch (input.action) {
    case 'lead_approve':
      if (dc.status !== 'submitted') return fail(409, 'This declaration is not waiting for the project lead.')
      if (!isLead) return fail(403, 'Only the project lead or the declarer\'s line manager can approve this.')
      patch = { status: 'lead_approved', lead_approved_by: input.actorId, lead_approved_at: now }
      break
    case 'accept':
      if (dc.status !== 'lead_approved') return fail(409, 'The project lead has to approve this first.')
      if (!isFinance) return fail(403, 'Only finance can accept a declaration.')
      if (dc.lead_approved_by === input.actorId) {
        return fail(403, 'The person who approved as lead cannot also accept for finance.')
      }
      patch = { status: 'accepted', accepted_by: input.actorId, accepted_at: now }
      notice = { to: [dc.declared_by], title: 'Declaration accepted', message: `${dc.reference} (${formatETB(dc.amount)}) was accepted by finance.` }
      break
    case 'reject':
      if (dc.status === 'accepted' || dc.status === 'rejected') return fail(409, 'This declaration is already closed.')
      if (dc.status === 'submitted' ? !(isLead || isFinance) : !isFinance) {
        return fail(403, 'You cannot reject this declaration at its current stage.')
      }
      if (!input.reason?.trim()) return fail(400, 'Give a reason for the rejection.')
      patch = { status: 'rejected', rejected_reason: input.reason.trim() }
      notice = { to: [dc.declared_by], title: 'Declaration rejected', message: `${dc.reference}: ${input.reason.trim()}` }
      break
    default:
      return fail(400, 'Unknown action')
  }

  const { data: updated, error } = await admin.from('payment_declarations')
    .update(patch).eq('id', dc.id).eq('status', dc.status)
    .select(DECLARATION_SELECT).single()
  if (error || !updated) return fail(409, error?.message ?? 'The declaration changed; reload and try again.')

  if (input.action === 'lead_approve') {
    await notifyFinance(admin, dc, 'Payment declaration to accept',
      `${dc.reference}: ${formatETB(dc.amount)} to ${dc.payee_name} — approved by the project lead`)
    // Finance (and the GM) accept; never the declarer or the person who just approved.
    const { data: fin } = await admin.from('profiles').select('id')
      .in('role', FINANCE_ROLES).eq('status', 'active')
    const acceptors = (fin ?? []).map((r) => r.id).filter((id) => id !== dc.declared_by && id !== input.actorId)
    await telegramDeclaration(admin, acceptors, updated as unknown as PaymentDeclaration, 'finance')
  }
  if (notice) {
    await notifyInApp(admin, notice.to, notice.title, notice.message)
    await telegramText(admin, notice.to, `${input.action === 'accept' ? '✅' : '❌'} ${notice.title}\n${notice.message}`)
  }

  if (dc.payment_request_id) {
    await admin.from('payment_events').insert({
      payment_request_id: dc.payment_request_id,
      actor_id: input.actorId,
      action: `declaration_${input.action}`,
      note: `${dc.reference}: ${input.action.replace('_', ' ')}${input.reason ? ` — ${input.reason}` : ''}`,
    })
  }
  if (dc.payment_request_id) scheduleRegisterSyncForRequest(admin, dc.payment_request_id, [dc.payment_date])
  else scheduleRegisterSync(admin, [dc.payment_date])
  return { ok: true, data: updated as unknown as PaymentDeclaration }
}

/** Signed link for a declaration's evidence photo, if any. */
export async function signEvidence(admin: SupabaseClient, dcs: PaymentDeclaration[]): Promise<PaymentDeclaration[]> {
  return Promise.all(dcs.map(async (d) => {
    if (!d.evidence_path) return d
    const { data } = await admin.storage.from(PAYMENT_BUCKET).createSignedUrl(d.evidence_path, 3600)
    return { ...d, evidence_url: data?.signedUrl }
  }))
}
