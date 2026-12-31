/**
 * Shared finance server actions.
 *
 * The web route handlers (app/api/finance/*) AND the Telegram bot
 * (lib/telegram/*) both call these functions, so the status machine,
 * segregation-of-duties rules and audit logging live in exactly one place.
 *
 * All privileged writes go through the service-role admin client and every
 * money action is appended to `payment_events`.
 */
import { createClient as createAdmin, type SupabaseClient } from '@supabase/supabase-js'
import type {
  PaymentRequest,
  PaymentAction,
  PaymentMethod,
  SourceChannel,
  PaymentCategory,
} from '@/types/finance'
import { canApproveRoute } from '@/types/finance'
import {
  notifyApproversTelegram,
  notifyFinanceOfNewTelegram,
  sendClarificationTelegram,
  sendReadyToPayTelegram,
  sendFileTelegram,
  sendReceiptButton,
  sendStatusUpdateTelegram,
} from '@/lib/telegram/notify'
import { paidGroupNotice } from '@/lib/telegram/group'
import { after } from 'next/server'
import { scheduleRegisterSync } from '@/lib/finance-sheets'
import { fileDocument } from '@/lib/finance-drive'
import { PAYMENT_BUCKET } from '@/lib/finance-storage'

export function financeAdminClient(): SupabaseClient {
  return createAdmin(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
}

export const PR_SELECT = `*,
  requester:profiles!payment_requests_requester_id_fkey(id, name, role),
  approver:profiles!payment_requests_approved_by_fkey(id, name),
  payer:profiles!payment_requests_paid_by_fkey(id, name),
  vendor:vendors(*),
  project:projects(id, name, lead_id),
  cost_center:cost_centers(id, code, name)`

export function formatETB(amount: number, currency = 'ETB'): string {
  const n = Number(amount).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${n} ${currency}`
}

// ── Audit + notifications ───────────────────────────────────────────────────
export async function logEvent(
  admin: SupabaseClient,
  requestId: string,
  actorId: string | null,
  action: string,
  fromStatus: string | null,
  toStatus: string | null,
  note: string | null
) {
  await admin.from('payment_events').insert({
    payment_request_id: requestId,
    actor_id: actorId,
    action,
    from_status: fromStatus,
    to_status: toStatus,
    note,
  })
}

export async function notifyInApp(
  admin: SupabaseClient,
  userIds: string[],
  title: string,
  message: string
) {
  if (!userIds.length) return
  await admin.from('notifications').insert(
    userIds.map((id) => ({
      user_id: id,
      title,
      message,
      type: 'task_assigned', // reuse existing notification type (see Leave module)
      task_id: null,
    }))
  )
}

async function telegramIdForUser(
  admin: SupabaseClient,
  userId: string
): Promise<number | null> {
  try {
    const { data } = await admin
      .from('profiles')
      .select('telegram_user_id')
      .eq('id', userId)
      .maybeSingle()
    return (data as { telegram_user_id: number | null } | null)?.telegram_user_id ?? null
  } catch {
    return null
  }
}

/** Roles that approve, pay and register expenses: all hear about every request. */
export const FINANCE_TEAM_ROLES = ['finance', 'finance_manager', 'admin'] as const

interface TeamMember {
  id: string
  role: string
  telegram_user_id: number | null
}

/** Active finance/admin people, minus anyone excluded (requester, actor). */
async function financeTeam(admin: SupabaseClient, exclude: (string | null | undefined)[]): Promise<TeamMember[]> {
  const { data } = await admin
    .from('profiles')
    .select('id, role, telegram_user_id')
    .in('role', FINANCE_TEAM_ROLES as unknown as string[])
    .eq('status', 'active')
  const skip = new Set(exclude.filter(Boolean))
  return ((data ?? []) as TeamMember[]).filter((p) => !skip.has(p.id))
}

/**
 * Who hears about a new request (never the requester themself):
 *  - people who can approve it (the routed role, or admin) get the approval
 *    message, with Approve / Clarify / Reject buttons on Telegram;
 *  - the rest of finance/admin get a heads-up without buttons, so they know
 *    a payment is coming and can register it later.
 */
export function splitNewRequestAudience(pr: Pick<PaymentRequest, 'current_approver_role'>, team: TeamMember[]) {
  const role = pr.current_approver_role || 'finance'
  const canApprove = (m: TeamMember) => canApproveRoute(m.role, role)
  return {
    approvers: team.filter(canApprove),
    informed: team.filter((m) => !canApprove(m)),
  }
}

/**
 * Only purchases go through Telegram. Per diem, accommodation, payroll and
 * other sensitive payments stay in the web app (in-app notifications only).
 */
export function onTelegram(pr: Pick<PaymentRequest, 'category'>): boolean {
  return (pr.category ?? 'purchase') === 'purchase'
}

function chatIdsOf(members: TeamMember[]): number[] {
  return members.map((m) => m.telegram_user_id).filter((v): v is number => v != null)
}

async function notifyApproversOfNew(admin: SupabaseClient, pr: PaymentRequest) {
  const team = await financeTeam(admin, [pr.requester_id])
  const { approvers, informed } = splitNewRequestAudience(pr, team)

  const requesterName = pr.requester?.name ?? 'A staff member'
  const summary = `${requesterName} requested ${formatETB(pr.amount, pr.currency)} — ${pr.purpose} (${pr.reference})`

  await notifyInApp(admin, approvers.map((a) => a.id), 'Payment request awaiting approval', summary)
  await notifyInApp(admin, informed.map((a) => a.id), 'New payment request',
    `${summary}. Waiting for ${pr.current_approver_role ?? 'finance'} approval.`)

  // Telegram is best-effort; never block request creation.
  if (!onTelegram(pr)) return
  try {
    const approverChats = chatIdsOf(approvers)
    const informedChats = chatIdsOf(informed)
    await Promise.all([
      approverChats.length ? notifyApproversTelegram(pr, approverChats) : null,
      informedChats.length ? notifyFinanceOfNewTelegram(pr, informedChats) : null,
    ])
  } catch {
    /* best effort */
  }
}

/** The latest clarification question asked on a request, and who asked it. */
async function lastClarifyQuestion(admin: SupabaseClient, requestId: string): Promise<{ question: string | null; askedBy: string | null }> {
  const { data } = await admin
    .from('payment_events')
    .select('note, actor_id')
    .eq('payment_request_id', requestId)
    .eq('action', 'clarify')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return { question: (data?.note as string | null) ?? null, askedBy: (data?.actor_id as string | null) ?? null }
}

/**
 * The requester answered, so the request is back in the queue. Everyone who
 * can approve it, plus whoever asked, gets the question and the answer; on
 * Telegram the approvers get fresh Approve / Clarify / Reject buttons.
 */
async function notifyApproversOfReply(admin: SupabaseClient, pr: PaymentRequest, answer: string) {
  const { question, askedBy } = await lastClarifyQuestion(admin, pr.id)
  const team = await financeTeam(admin, [pr.requester_id])
  const { approvers } = splitNewRequestAudience(pr, team)
  const asker = team.find((m) => m.id === askedBy)
  const audience = asker && !approvers.includes(asker) ? [...approvers, asker] : approvers
  const canApprove = new Set(approvers.map((a) => a.id))

  const requesterName = pr.requester?.name ?? 'The requester'
  await notifyInApp(admin, audience.map((a) => a.id), 'Clarification answered',
    `${requesterName} answered on ${pr.reference} (${formatETB(pr.amount, pr.currency)}): ${answer}`)

  if (!onTelegram(pr)) return
  try {
    const withButtons = chatIdsOf(audience.filter((m) => canApprove.has(m.id)))
    const without = chatIdsOf(audience.filter((m) => !canApprove.has(m.id)))
    const plain = `💬 ${requesterName} answered on ${pr.reference}\n\n${question ? `Question: ${question}\n` : ''}Answer: ${answer}`
    await Promise.all([
      withButtons.length ? notifyApproversTelegram(pr, withButtons, { question, answer }) : null,
      ...without.map((id) => sendStatusUpdateTelegram(id, plain)),
    ])
  } catch {
    /* best effort */
  }
}

// ── Create ──────────────────────────────────────────────────────────────────
export interface CreatePaymentRequestInput {
  requesterId: string
  amount: number
  currency?: string
  purpose: string
  vendorId?: string | null
  projectId?: string | null
  costCenterId?: string | null
  coaCode?: string | null
  paymentMethod?: PaymentMethod | null
  isProjectRelated?: boolean
  sourceChannel?: SourceChannel
  /** purchase (default; the only kind raised from Telegram) or a sensitive category */
  category?: PaymentCategory
  /** goods | service — decides withholding (3% over the thresholds in tax_settings) */
  supplyType?: 'goods' | 'service' | null
  /** VAT included in `amount` (0 when the supplier is not VAT-registered) */
  vatAmount?: number | null
  /** Trip details for per diem / accommodation (migration 0012) */
  details?: Record<string, unknown> | null
  /** The payroll run that raised it (migration 0012) */
  payrollRunId?: string | null
}

export async function createPaymentRequest(
  input: CreatePaymentRequestInput
): Promise<PaymentRequest> {
  if (!input.amount || input.amount <= 0) throw new Error('Amount must be greater than zero')
  if (!input.purpose?.trim()) throw new Error('Purpose is required')

  const admin = financeAdminClient()
  const { data, error } = await admin
    .from('payment_requests')
    .insert({
      requester_id: input.requesterId,
      amount: input.amount,
      currency: input.currency || 'ETB',
      purpose: input.purpose.trim(),
      vendor_id: input.vendorId ?? null,
      project_id: input.projectId ?? null,
      cost_center_id: input.costCenterId ?? null,
      coa_code: input.coaCode ?? null,
      payment_method: input.paymentMethod ?? null,
      is_project_related: input.isProjectRelated ?? !!input.projectId,
      source_channel: input.sourceChannel || 'web',
      category: input.category || 'purchase',
      supply_type: input.supplyType ?? null,
      vat_amount: input.vatAmount && input.vatAmount > 0 ? input.vatAmount : 0,
      // Only sent when set, so requests still work before migration 0012.
      ...(input.details ? { details: input.details } : {}),
      ...(input.payrollRunId ? { payroll_run_id: input.payrollRunId } : {}),
      // reference / requires_check / current_approver_role set by DB trigger;
      // amount_before_vat / wht_amount / net_payable by the tax trigger
    })
    .select(PR_SELECT)
    .single()

  if (error) throw new Error(error.message)
  const pr = data as PaymentRequest

  await logEvent(admin, pr.id, input.requesterId, 'submit', null, pr.status,
    `Payment request ${pr.reference} submitted via ${pr.source_channel}`)
  await notifyApproversOfNew(admin, pr)
  return pr
}

// ── Attach a document ─────────────────────────────────────────────────────────
export async function attachDocument(input: {
  requestId: string
  kind: PaymentDocKind
  url: string
  fileName: string
  uploadedBy: string
  mimeType?: string | null
}): Promise<string> {
  const admin = financeAdminClient()
  const { data, error } = await admin.from('payment_documents').insert({
    payment_request_id: input.requestId,
    kind: input.kind,
    url: input.url,
    file_name: input.fileName,
    uploaded_by: input.uploadedBy,
    mime_type: input.mimeType ?? null,
  }).select('id').single()
  if (error) throw new Error(error.message)
  await logEvent(admin, input.requestId, input.uploadedBy, 'document', null, null,
    `Attached ${input.kind}: ${input.fileName}`)
  scheduleDriveFiling(admin, data.id)
  return data.id
}

/** Copy a document to Google Drive after the response is sent (best effort). */
export function scheduleDriveFiling(admin: SupabaseClient, documentId: string) {
  const job = () => fileDocument(admin, documentId)
  try {
    after(job)
  } catch {
    // Outside a request scope (scripts/tests): run now, ignore failures.
    void job().catch(() => {})
  }
}

type PaymentDocKind = import('@/types/finance').DocumentKind

// ── Action machine ────────────────────────────────────────────────────────────
export interface PerformActionInput {
  requestId: string
  actorId: string
  actorRole: string
  action: PaymentAction
  reason?: string | null
  bpvNumber?: string | null
  bankAdviceRef?: string | null
  paymentMethod?: PaymentMethod | null
  whtReceiptNumber?: string | null
  transactionRef?: string | null
  /** Account it was paid from; required for bank transfers and cheques when there is more than one bank */
  bankAccountId?: string | null
}

export interface ActionResult {
  ok: boolean
  status?: number
  error?: string
  request?: PaymentRequest
}

function fail(status: number, error: string): ActionResult {
  return { ok: false, status, error }
}

/** Role + segregation-of-duties + status guards. Returns an error result or null. */
function checkGuards(pr: PaymentRequest, input: PerformActionInput): ActionResult | null {
  const { action, actorId, actorRole } = input
  const isApproverRole = canApproveRoute(actorRole, pr.current_approver_role)
  const isFinanceOrAdmin = actorRole === 'finance' || actorRole === 'finance_manager' || actorRole === 'admin'

  switch (action) {
    case 'approve':
    case 'reject':
    case 'clarify': {
      const allowed = action === 'clarify' ? ['submitted'] : ['submitted', 'clarification']
      if (!allowed.includes(pr.status)) {
        return fail(400, `This request cannot be ${action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'sent back for clarification'} from status "${pr.status}".`)
      }
      if (!isApproverRole) {
        return fail(403, 'You are not the designated approver for this request.')
      }
      // HARD SoD: requester != approver
      if (actorId === pr.requester_id) {
        return fail(403, 'Segregation of duties: the requester cannot approve, reject or clarify their own request.')
      }
      return null
    }
    case 'pay': {
      if (!['approved', 'processing'].includes(pr.status)) {
        return fail(400, `Only approved requests can be paid (current status: "${pr.status}").`)
      }
      if (!isFinanceOrAdmin) {
        return fail(403, 'Only finance or admin can settle a payment.')
      }
      // HARD SoD: approver != payer
      if (pr.approved_by && actorId === pr.approved_by) {
        return fail(403, 'Segregation of duties: the approver cannot also be the payer.')
      }
      if (pr.requires_check && !input.bpvNumber?.trim()) {
        return fail(400, 'A BPV / check number is required for this payment (amount over 30,000 ETB).')
      }
      if (Number(pr.wht_amount) > 0 && !(input.whtReceiptNumber?.trim() || pr.wht_receipt_number)) {
        return fail(400, `This payment withholds ${formatETB(pr.wht_amount)}: enter the withholding receipt number.`)
      }
      return null
    }
    case 'post': {
      if (pr.status !== 'paid') {
        return fail(400, `Only paid requests can be posted (current status: "${pr.status}").`)
      }
      if (!isFinanceOrAdmin) {
        return fail(403, 'Only finance or admin can post a payment to the books.')
      }
      return null
    }
    case 'reply': {
      if (pr.status !== 'clarification') {
        return fail(400, `Only a request waiting for clarification can be answered (current status: "${pr.status}").`)
      }
      if (actorId !== pr.requester_id) {
        return fail(403, 'Only the requester can answer a clarification.')
      }
      if (!input.reason?.trim()) {
        return fail(400, 'Write your answer to the question.')
      }
      return null
    }
    case 'cancel': {
      if (!['draft', 'submitted', 'clarification'].includes(pr.status)) {
        return fail(400, `Only requests that are not yet approved can be cancelled (current status: "${pr.status}").`)
      }
      if (actorId !== pr.requester_id && actorRole !== 'admin') {
        return fail(403, 'Only the requester or an admin can cancel this request.')
      }
      return null
    }
    default:
      return fail(400, 'Unknown action.')
  }
}

export const BANK_REQUIRED = 'Choose the bank account it was paid from.'

/**
 * Which account a payment leaves from. A bank transfer or cheque must name
 * one; with a single active bank account it is filled in automatically.
 * Telebirr, petty cash and "other" may name one but need not.
 */
export async function resolvePayingAccount(
  admin: SupabaseClient,
  pr: Pick<PaymentRequest, 'payment_method' | 'transaction_ref' | 'bank_account_id'>,
  input: Pick<PerformActionInput, 'paymentMethod' | 'transactionRef' | 'bankAccountId'>,
): Promise<{ ok: true; id: string | null } | { ok: false; error: string }> {
  const chosen = input.bankAccountId || pr.bank_account_id || null
  const { data: accounts, error } = await admin.from('bank_accounts').select('id, kind').eq('is_active', true)
  if (error) return { ok: true, id: chosen } // bank accounts not set up yet (before migrations 0010/0011)
  if (chosen) {
    return accounts?.some((a) => a.id === chosen)
      ? { ok: true, id: chosen }
      : { ok: false, error: 'That bank account is not active.' }
  }
  const method = input.paymentMethod || pr.payment_method
  const viaBank = method === 'bank_transfer' || method === 'check' ||
    (!method && !!(input.transactionRef?.trim() || pr.transaction_ref))
  if (!viaBank) return { ok: true, id: null }
  const banks = (accounts ?? []).filter((a) => a.kind !== 'cash')
  if (banks.length === 1) return { ok: true, id: banks[0].id }
  if (banks.length === 0) return { ok: true, id: null }
  return { ok: false, error: BANK_REQUIRED }
}

export async function performAction(input: PerformActionInput): Promise<ActionResult> {
  const admin = financeAdminClient()
  const { data: existing, error: fErr } = await admin
    .from('payment_requests')
    .select('*')
    .eq('id', input.requestId)
    .single()
  if (fErr || !existing) return fail(404, 'Payment request not found.')
  const pr = existing as PaymentRequest

  const guard = checkGuards(pr, input)
  if (guard) return guard

  let bankAccountId: string | null = null
  if (input.action === 'pay') {
    const bank = await resolvePayingAccount(admin, pr, input)
    if (!bank.ok) return fail(400, bank.error)
    bankAccountId = bank.id
  }

  const now = new Date().toISOString()
  let patch: Record<string, unknown> = {}
  let note: string | null = input.reason?.trim() || null

  switch (input.action) {
    case 'approve':
      patch = { status: 'approved', approved_by: input.actorId, approved_at: now, rejected_reason: null }
      break
    case 'reject':
      patch = { status: 'rejected', rejected_reason: input.reason?.trim() || 'No reason provided' }
      note = patch.rejected_reason as string
      break
    case 'clarify':
      patch = { status: 'clarification' }
      note = input.reason?.trim() || 'More information requested'
      break
    case 'pay':
      patch = {
        status: 'paid',
        paid_by: input.actorId,
        paid_at: now,
        bpv_number: input.bpvNumber?.trim() || pr.bpv_number,
        bank_advice_ref: input.bankAdviceRef?.trim() || pr.bank_advice_ref,
        payment_method: input.paymentMethod || pr.payment_method,
        wht_receipt_number: input.whtReceiptNumber?.trim() || pr.wht_receipt_number,
        transaction_ref: input.transactionRef?.trim() || pr.transaction_ref,
        // Only written when known, so this still works before migration 0011.
        ...(bankAccountId ? { bank_account_id: bankAccountId } : {}),
      }
      note = note || `Settled${patch.bpv_number ? ` · BPV ${patch.bpv_number}` : ''}`
      break
    case 'post':
      patch = { status: 'posted', posted_by: input.actorId, posted_at: now }
      note = note || 'Posted to the interim book of record'
      break
    case 'reply':
      // Back in the approvers' queue, with the answer in the audit trail.
      patch = { status: 'submitted' }
      note = input.reason!.trim()
      break
    case 'cancel':
      patch = { status: 'cancelled' }
      note = note || 'Request cancelled'
      break
  }

  const { data: updated, error } = await admin
    .from('payment_requests')
    .update(patch)
    .eq('id', input.requestId)
    .select(PR_SELECT)
    .single()

  // The receipt-before-paid and withholding DB gates raise here.
  if (error) {
    if (error.message.includes('payment_requests_transaction_ref_uniq')) {
      return fail(409, 'That bank transfer reference is already recorded on another payment.')
    }
    return fail(400, error.message)
  }
  const result = updated as PaymentRequest

  await logEvent(admin, pr.id, input.actorId, input.action, pr.status, result.status, note)
  await notifyAfterAction(admin, result, input.action, note)
  // Expense register: paid month tab + project budgets (committed / paid).
  scheduleRegisterSync(admin, [result.paid_at])
  return { ok: true, request: result }
}

async function notifyAfterAction(
  admin: SupabaseClient,
  pr: PaymentRequest,
  action: PaymentAction,
  note: string | null = null
) {
  const ref = pr.reference ?? 'your request'
  const amount = formatETB(pr.amount, pr.currency)

  const outcomes: Record<PaymentAction, { title: string; message: string } | null> = {
    approve: {
      title: 'Payment request approved',
      message: `${ref} (${amount}) was approved and is ready for payment.`,
    },
    reject: {
      title: 'Payment request rejected',
      message: `${ref} (${amount}) was rejected.${pr.rejected_reason ? ` Reason: ${pr.rejected_reason}` : ''}`,
    },
    clarify: {
      title: 'Clarification requested',
      message: `${ref} (${amount}) needs more information before it can be approved.${note ? ` Question: ${note}` : ''}`,
    },
    pay: {
      title: 'Payment settled',
      message: `${ref} (${amount}) has been paid.${pr.bpv_number ? ` BPV: ${pr.bpv_number}.` : ''}`,
    },
    post: {
      title: 'Payment posted',
      message: `${ref} (${amount}) has been posted to the books.`,
    },
    cancel: null,
    reply: null,
  }

  if (action === 'reply') {
    await notifyApproversOfReply(admin, pr, note ?? '')
    return
  }

  const outcome = outcomes[action]
  if (!outcome) return

  // Notify the requester in-app + Telegram. A clarification comes with a
  // Reply button so they can answer straight from the chat.
  await notifyInApp(admin, [pr.requester_id], outcome.title,
    action === 'clarify' ? `${outcome.message} Open the request and press Reply to answer.` : outcome.message)
  if (onTelegram(pr)) {
    try {
      const chatId = await telegramIdForUser(admin, pr.requester_id)
      if (action === 'pay') await sharePaymentProof(admin, pr, chatId)
      else if (chatId && action === 'clarify') await sendClarificationTelegram(chatId, pr, note)
      else if (chatId) await sendStatusUpdateTelegram(chatId, `${outcome.title}\n${outcome.message}`)
    } catch {
      /* best effort */
    }
  }

  // When approved, tell finance/admin it is ready to pay. The approver is left
  // out: segregation of duties stops them paying it.
  if (action === 'approve') {
    const payers = await financeTeam(admin, [pr.approved_by, pr.requester_id])
    const title = 'Payment ready to settle'
    const message = `${ref} (${amount}) — ${pr.purpose} — was approved${pr.approver?.name ? ` by ${pr.approver.name}` : ''} and is ready for payment.`
    await notifyInApp(admin, payers.map((p) => p.id), title, message)
    if (onTelegram(pr)) {
      try {
        await Promise.all(chatIdsOf(payers).map((id) => sendReadyToPayTelegram(id, pr)))
      } catch {
        /* best effort */
      }
    }
  }
}

// Proof of payment, most convincing first.
const PROOF_KINDS = ['bank_screenshot', 'bank_advice', 'bpv', 'receipt', 'invoice']

/** The proof of payment file for a request, downloaded from storage (or null). */
async function loadPaymentProof(admin: SupabaseClient, requestId: string): Promise<{ data: Uint8Array; name: string; mime: string } | null> {
  const { data: docs } = await admin
    .from('payment_documents')
    .select('kind, url, file_name, mime_type, created_at')
    .eq('payment_request_id', requestId)
    .in('kind', PROOF_KINDS)
    .order('created_at', { ascending: false })
  const list = (docs ?? []) as { kind: string; url: string; file_name: string; mime_type: string | null }[]
  const doc = PROOF_KINDS.map((k) => list.find((d) => d.kind === k)).find(Boolean)
  if (!doc) return null
  const { data: blob, error } = await admin.storage.from(PAYMENT_BUCKET).download(doc.url)
  if (error || !blob) return null
  const ext = doc.file_name.split('.').pop()?.toLowerCase() ?? ''
  const guessed = ext === 'pdf' ? 'application/pdf'
    : ['jpg', 'jpeg'].includes(ext) ? 'image/jpeg'
    : ext === 'png' ? 'image/png'
    : 'application/octet-stream'
  const mime = doc.mime_type || (blob.type && blob.type !== 'application/octet-stream' ? blob.type : guessed)
  return { data: new Uint8Array(await blob.arrayBuffer()), name: doc.file_name, mime }
}

/**
 * A purchase was paid: send the bank screenshot (or other proof) to the
 * requester and to the linked company group, asking for the supplier receipt.
 * Falls back to text when there is no file.
 */
async function sharePaymentProof(admin: SupabaseClient, pr: PaymentRequest, requesterChat: number | null) {
  const proof = await loadPaymentProof(admin, pr.id)
  const needsReceipt = !pr.receipt_status || ['pending', 'declared_rejected'].includes(pr.receipt_status)
  const toRequester = [
    `💵 Paid: ${pr.reference} — ${formatETB(pr.amount, pr.currency)}`,
    pr.purpose,
    pr.payer?.name ? `Paid by ${pr.payer.name}${pr.transaction_ref ? ` · ref ${pr.transaction_ref}` : ''}` : '',
    needsReceipt ? `\nNow tap 🧾 Send receipt and send a photo of the supplier receipt.` : '',
  ].filter(Boolean).join('\n')

  let groups: { chat_id: number }[] = []
  try {
    const { data } = await admin.from('telegram_groups').select('chat_id')
    groups = (data ?? []) as { chat_id: number }[]
  } catch {
    /* table missing before migration 0008 */
  }
  const groupText = paidGroupNotice(pr)
  const sends: Promise<unknown>[] = []
  if (requesterChat) {
    const markup = needsReceipt ? sendReceiptButton(pr.id) : undefined
    sends.push(proof ? sendFileTelegram(requesterChat, proof, toRequester, markup) : sendStatusUpdateTelegram(requesterChat, toRequester, markup))
  }
  for (const g of groups) {
    const chat = Number(g.chat_id)
    sends.push(proof ? sendFileTelegram(chat, proof, groupText) : sendStatusUpdateTelegram(chat, groupText))
  }
  await Promise.all(sends)
}
