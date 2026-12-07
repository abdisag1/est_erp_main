/**
 * Outbound Telegram notifications via the raw Bot API.
 *
 * Kept free of any dependency on the grammY bot instance (and on
 * lib/finance-actions) so it is safe to import from server routes and from the
 * shared finance actions without creating an import cycle. Every call is
 * best-effort: if the bot token is missing or Telegram errors, it resolves
 * quietly so finance flows are never blocked.
 */
import type { PaymentRequest, PaymentDeclaration } from '@/types/finance'

const TOKEN = process.env.TELEGRAM_BOT_TOKEN

function api(method: string) {
  return `https://api.telegram.org/bot${TOKEN}/${method}`
}

function money(amount: number, currency = 'ETB'): string {
  const n = Number(amount).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${n} ${currency}`
}

/** Minimal MarkdownV2 escaping for user-supplied text. */
function esc(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, (m) => `\\${m}`)
}

async function call(method: string, body: Record<string, unknown>): Promise<void> {
  if (!TOKEN) return
  try {
    await fetch(api(method), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    /* best effort */
  }
}

/**
 * Send a file (bank screenshot, receipt) with a caption. Images go as photos so
 * they show inline; anything else (PDF) as a document.
 */
export async function sendFileTelegram(
  chatId: number,
  file: { data: Uint8Array; name: string; mime: string },
  caption: string,
  replyMarkup?: Record<string, unknown>
): Promise<boolean> {
  if (!TOKEN) return false
  const asPhoto = /^image\/(jpeg|png|webp)$/.test(file.mime)
  const form = new FormData()
  form.append('chat_id', String(chatId))
  form.append('caption', caption.slice(0, 1024))
  if (replyMarkup) form.append('reply_markup', JSON.stringify(replyMarkup))
  form.append(asPhoto ? 'photo' : 'document', new Blob([new Uint8Array(file.data)], { type: file.mime }), file.name)
  try {
    const res = await fetch(api(asPhoto ? 'sendPhoto' : 'sendDocument'), { method: 'POST', body: form })
    return res.ok
  } catch {
    return false
  }
}

/** Tell a payer an approved request is ready, with a 💵 Mark paid button. */
export async function sendReadyToPayTelegram(chatId: number, pr: PaymentRequest): Promise<void> {
  const wht = Number(pr.wht_amount ?? 0)
  const lines = [
    `💸 Ready to pay`,
    ``,
    `${pr.reference ?? ''} — ${money(pr.amount, pr.currency)}`,
    pr.purpose,
  ]
  if (pr.requester?.name) lines.push(`Requested by: ${pr.requester.name}`)
  if (pr.approver?.name) lines.push(`Approved by: ${pr.approver.name}`)
  if (wht > 0) lines.push(`Pay the supplier ${money(Number(pr.net_payable ?? pr.amount), pr.currency)} (withholding ${money(wht, pr.currency)}).`)
  if (pr.requires_check) lines.push(`⚠️ Over 30,000 ETB: a BPV / cheque number is needed.`)
  lines.push(``, `After paying, tap Mark paid and send the bank screenshot.`)
  await call('sendMessage', {
    chat_id: chatId,
    text: lines.join('\n'),
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: '💵 Mark paid', callback_data: `fin:pay:${pr.id}` }]] },
  })
}

/** Plain (unformatted) status message — avoids MarkdownV2 escaping pitfalls. */
export async function sendStatusUpdateTelegram(chatId: number, text: string, replyMarkup?: Record<string, unknown>): Promise<void> {
  await call('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) })
}

/** Buttons under the "Paid" message: record the supplier receipt, or declare there is none. */
export function sendReceiptButton(prId: string) {
  return {
    inline_keyboard: [[
      { text: '🧾 Send receipt', callback_data: `fin:rcpt:${prId}` },
      { text: '📝 No receipt', callback_data: `fin:decl:${prId}` },
    ]],
  }
}

const REASON_LABELS: Record<string, string> = {
  casual_labour: 'Casual labour',
  local_transport: 'Local transport',
  site_fee: 'Site or community fee',
  loading: 'Loading / unloading',
  other: 'Other',
}

/** Plain-text summary of a declaration (payment made without a receipt). */
export function declarationText(dc: PaymentDeclaration, heading: string): string {
  const lines = [
    heading,
    ``,
    `${dc.reference ?? ''} — ${money(dc.amount)}`,
    `Paid to: ${dc.payee_name}${dc.payee_phone ? ` (${dc.payee_phone})` : ''}`,
    `For: ${REASON_LABELS[dc.reason_category] ?? dc.reason_category} — ${dc.reason}`,
    `Date: ${dc.payment_date}${dc.place ? ` · ${dc.place}` : ''}`,
  ]
  if (dc.project?.name) lines.push(`Project: ${dc.project.name}`)
  if (dc.declarer?.name) lines.push(`Declared by: ${dc.declarer.name}`)
  lines.push(`Evidence photo: ${dc.evidence_path ? 'yes (in the ERP)' : 'none'}`)
  if (dc.possible_split) lines.push(`⚠️ Same person, payee and day as another declaration — possible split.`)
  return lines.join('\n')
}

/**
 * Ask someone to act on a declaration: the project lead / line manager
 * (Approve) or finance (Accept), with Reject.
 */
export async function sendDeclarationForActionTelegram(
  chatIds: number[],
  dc: PaymentDeclaration,
  stage: 'lead' | 'finance'
): Promise<void> {
  const text = declarationText(dc, stage === 'lead' ? '📝 Declaration to approve (no receipt)' : '📝 Declaration to accept (approved by the lead)')
  const reply_markup = {
    inline_keyboard: [[
      stage === 'lead'
        ? { text: '✅ Approve', callback_data: `dc:lead_approve:${dc.id}` }
        : { text: '✅ Accept', callback_data: `dc:accept:${dc.id}` },
      { text: '❌ Reject', callback_data: `dc:reject:${dc.id}` },
    ]],
  }
  await Promise.all(chatIds.map((chat_id) =>
    call('sendMessage', { chat_id, text, reply_markup, disable_web_page_preview: true })))
}

export interface ClarificationReply {
  question: string | null
  answer: string
}

function approvalText(pr: PaymentRequest, reply?: ClarificationReply): string {
  const lines = [
    reply ? `💬 *Clarification answered — ready for approval*` : `💰 *Payment request for approval*`,
    ``,
    `*Ref:* ${esc(pr.reference ?? '—')}`,
    `*Amount:* ${esc(money(pr.amount, pr.currency))}`,
    `*Purpose:* ${esc(pr.purpose)}`,
  ]
  if (pr.requester?.name) lines.push(`*Requested by:* ${esc(pr.requester.name)}`)
  if (pr.project?.name) lines.push(`*Project:* ${esc(pr.project.name)}`)
  if (pr.requires_check) lines.push(`⚠️ Requires a check \\(over 30,000 ETB\\)`)
  if (reply) {
    lines.push(``)
    if (reply.question) lines.push(`*Question:* ${esc(reply.question)}`)
    lines.push(`*Answer:* ${esc(reply.answer)}`)
  }
  return lines.join('\n')
}

/**
 * Tell the requester what the approver needs, with a Reply button. The bot
 * then takes their next message (and any photo/file) as the answer.
 */
export async function sendClarificationTelegram(
  chatId: number,
  pr: PaymentRequest,
  question: string | null
): Promise<void> {
  const text = [
    `❓ Clarification requested`,
    ``,
    `${pr.reference ?? ''} — ${money(pr.amount, pr.currency)}`,
    pr.purpose,
    ``,
    `Question: ${question ?? 'More information is needed.'}`,
    ``,
    `Tap Reply to answer. You can also send a photo or file with your answer.`,
  ].join('\n')
  await call('sendMessage', {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: '💬 Reply', callback_data: `fin:reply:${pr.id}` }]] },
  })
}

function approvalKeyboard(prId: string) {
  return {
    inline_keyboard: [
      [
        { text: '✅ Approve', callback_data: `fin:approve:${prId}` },
        { text: '❓ Clarify', callback_data: `fin:clarify:${prId}` },
        { text: '❌ Reject', callback_data: `fin:reject:${prId}` },
      ],
    ],
  }
}

/**
 * Heads-up for finance/admin people who can't approve this request themselves
 * (it is routed to another role) but must know it exists. No buttons.
 */
export async function notifyFinanceOfNewTelegram(
  pr: PaymentRequest,
  chatIds: number[]
): Promise<void> {
  const lines = [
    `🆕 New payment request`,
    ``,
    `Ref: ${pr.reference ?? '—'}`,
    `Amount: ${money(pr.amount, pr.currency)}`,
    `Purpose: ${pr.purpose}`,
  ]
  if (pr.requester?.name) lines.push(`Requested by: ${pr.requester.name}`)
  if (pr.project?.name) lines.push(`Project: ${pr.project.name}`)
  lines.push(``, `Waiting for ${pr.current_approver_role ?? 'finance'} approval.`)
  const text = lines.join('\n')
  await Promise.all(chatIds.map((chatId) => sendStatusUpdateTelegram(chatId, text)))
}

/** Send an approval message with inline buttons to each linked approver. */
export async function notifyApproversTelegram(
  pr: PaymentRequest,
  chatIds: number[],
  reply?: ClarificationReply
): Promise<void> {
  const text = approvalText(pr, reply)
  const reply_markup = approvalKeyboard(pr.id)
  await Promise.all(
    chatIds.map((chatId) =>
      call('sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'MarkdownV2',
        reply_markup,
        disable_web_page_preview: true,
      })
    )
  )
}
