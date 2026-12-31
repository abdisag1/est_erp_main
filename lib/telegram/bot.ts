/**
 * grammY bot for Telegram-based finance intake.
 *
 * All money actions go through the shared server functions in
 * lib/finance-actions (same rules as the web PATCH), and the bot never trusts
 * Telegram-supplied identity beyond the linked profile mapping.
 *
 * Conversation state is kept in a Supabase-backed session store
 * (telegram_sessions), so the flow survives the stateless webhook runtime.
 */
import {
  Bot,
  InlineKeyboard,
  session,
  type Context,
  type SessionFlavor,
  type StorageAdapter,
} from 'grammy'
import { createClient as createAdmin, type SupabaseClient } from '@supabase/supabase-js'
import { createPaymentRequest, performAction, attachDocument, formatETB, BANK_REQUIRED } from '@/lib/finance-actions'
import { addSupplierReceipt, createDeclaration, actOnDeclaration, type DeclarationAction } from '@/lib/finance-declarations'
import { parseAmount, parseReceiptDate, parseTin, standardVat, addisToday, receiptLine, amountMismatch } from '@/lib/telegram/receipt'
import { PAYMENT_BUCKET, ensurePaymentBucket } from '@/lib/finance-storage'
import {
  isGroupChat, ownCommand, findReferences, guessDocKind, canAttachTo,
  FINANCE_ROLES, GROUP_ADMIN_ROLES,
} from '@/lib/telegram/group'
import type { DeclarationReason as DeclarationReasonType } from '@/types/finance'
import {
  DOCUMENT_KIND_LABELS,
  PAYMENT_STATUS_LABELS,
  type PaymentRequest,
  type PaymentAction,
} from '@/types/finance'

// ── Session + context types ─────────────────────────────────────────────────
interface PayFlow {
  step: 'amount' | 'purpose' | 'project' | 'document'
  amount?: number
  purpose?: string
  projectId?: string | null
}
interface AwaitingReason {
  action: 'reject' | 'clarify'
  requestId: string
  messageId: number
  chatId: number
}
/** Requester tapped Reply on a clarification: the next text is the answer. */
interface AwaitingReply {
  requestId: string
  reference: string
  attached: number
}
/** Payer tapped 💵 Mark paid: collect proof and references, then settle. */
interface SettleFlow {
  requestId: string
  reference: string
  step: 'proof' | 'ftref' | 'bpv' | 'wht' | 'bank'
  hasProof: boolean
  /** Account it was paid from (asked only when there is more than one bank) */
  bankAccountId?: string
  transactionRef?: string | null
  bpv?: string
  wht?: string
  needsBpv: boolean
  needsWht: boolean
  hadMethod: boolean
  chatId: number
  messageId: number
}
/** Recording a supplier receipt: photo, then the numbers typed from it. */
interface ReceiptFlow {
  requestId: string
  reference: string
  purpose: string
  category: string
  paidAmount: number
  step: 'photo' | 'number' | 'supplier' | 'tin' | 'date' | 'base' | 'vat'
  documentId?: string | null
  photo?: { fileId: string; isDocument: boolean }
  fromGroup?: { chatId: number; messageId: number }
  supplierDefault?: string | null
  tinDefault?: string | null
  number?: string
  supplier?: string
  tin?: string | null
  date?: string
  base?: number
}
/** /declare: a payment made without a receipt (up to the declaration limit). */
interface DeclareFlow {
  step: 'amount' | 'payee' | 'phone' | 'category' | 'reason' | 'place' | 'date' | 'project' | 'evidence' | 'confirm'
  limit: number
  paymentRequestId?: string | null
  reference?: string | null
  projectId?: string | null
  projectName?: string | null
  amount?: number
  payee?: string
  phone?: string | null
  category?: string
  reason?: string
  place?: string | null
  date?: string
  evidencePath?: string | null
  evidenceName?: string | null
}
/** Rejecting a declaration: the next text is the reason. */
interface AwaitingDcReason {
  id: string
  chatId: number
  messageId: number
}
interface SessionData {
  declare?: DeclareFlow
  awaitingDcReason?: AwaitingDcReason
  receipt?: ReceiptFlow
  pay?: PayFlow
  awaitingReason?: AwaitingReason
  awaitingReply?: AwaitingReply
  settle?: SettleFlow
}

interface ProfileRow {
  id: string
  name: string
  role: string
}

type BotContext = Context & SessionFlavor<SessionData> & { profile?: ProfileRow }

// ── Admin client + session storage ──────────────────────────────────────────
function admin(): SupabaseClient {
  return createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
}

function supabaseSessionStorage(): StorageAdapter<SessionData> {
  const db = admin()
  return {
    async read(key) {
      const { data } = await db.from('telegram_sessions').select('value').eq('key', key).maybeSingle()
      return (data?.value as SessionData | undefined) ?? undefined
    },
    async write(key, value) {
      await db.from('telegram_sessions').upsert(
        { key, value, updated_at: new Date().toISOString() },
        { onConflict: 'key' }
      )
    },
    async delete(key) {
      await db.from('telegram_sessions').delete().eq('key', key)
    },
  }
}

async function resolveProfile(telegramUserId: number): Promise<ProfileRow | null> {
  const { data } = await admin()
    .from('profiles')
    .select('id, name, role, status')
    .eq('telegram_user_id', telegramUserId)
    .maybeSingle()
  if (!data || (data as { status: string }).status !== 'active') return null
  return { id: data.id, name: data.name, role: data.role }
}

// ── File download → private bucket ──────────────────────────────────────────
async function uploadTelegramFile(
  bot: Bot<BotContext>,
  fileId: string,
  fileName: string,
  requestId: string,
  uploadedBy: string
): Promise<string> {
  const file = await bot.api.getFile(fileId)
  const url = `https://api.telegram.org/file/bot${process.env.TELEGRAM_BOT_TOKEN}/${file.file_path}`
  const res = await fetch(url)
  const buffer = Buffer.from(await res.arrayBuffer())

  const db = admin()
  await ensurePaymentBucket(db)
  const safeName = fileName.replace(/[^a-zA-Z0-9.\-_]/g, '_')
  const path = `${requestId}/${uploadedBy}/${Date.now()}-${safeName}`
  await db.storage.from(PAYMENT_BUCKET).upload(path, buffer, {
    contentType: res.headers.get('content-type') ?? 'application/octet-stream',
  })
  return path
}

// ── Build + configure the bot (memoised, initialised once) ───────────────────
let botPromise: Promise<Bot<BotContext>> | null = null

export function getBot(): Promise<Bot<BotContext>> {
  if (!botPromise) botPromise = buildBot()
  return botPromise
}

async function buildBot(): Promise<Bot<BotContext>> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set')

  const bot = new Bot<BotContext>(token)

  // ── Groups: housekeeping, then stay quiet ─────────────────────────────────
  // Runs before the session store so ordinary group chatter costs nothing.
  bot.use(async (ctx, next) => {
    // Bot removed from a group → forget the link.
    const member = ctx.myChatMember
    if (member) {
      if (['left', 'kicked'].includes(member.new_chat_member.status)) {
        await admin().from('telegram_groups').delete().eq('chat_id', member.chat.id)
      }
      return
    }
    // A group upgraded to a supergroup gets a new id.
    const migrateTo = ctx.message?.migrate_to_chat_id
    if (migrateTo && ctx.chat) {
      await admin().from('telegram_groups').update({ chat_id: migrateTo }).eq('chat_id', ctx.chat.id)
      return
    }
    if (!isGroupChat(ctx.chat?.type)) return next()

    // In a group the bot only reacts to commands and to photos/files whose
    // caption names a payment request. Everything else is ignored.
    if (ctx.callbackQuery) { await ctx.answerCallbackQuery(); return }
    const msg = ctx.message
    if (!msg) return
    if (ownCommand(msg.text, ctx.me.username ?? '')) return next()
    if ((msg.photo || msg.document) && findReferences(msg.caption).length) return next()
  })

  bot.use(session({
    initial: (): SessionData => ({}),
    storage: supabaseSessionStorage(),
    getSessionKey: (ctx) => ctx.from?.id.toString(),
  }))

  // ── /start — open to everyone (explains linking) ──────────────────────────
  bot.command('start', async (ctx) => {
    if (isGroupChat(ctx.chat.type)) {
      await ctx.reply(
        'In this group I attach files to payment requests: post a photo or file with the ' +
        'request reference in the caption, e.g. "PR-2026-000014 receipt".\n\n' +
        'Raise requests, approve and check status in a private chat with me.',
        { reply_markup: privateChatButton(ctx) }
      )
      return
    }
    await ctx.reply(
      'Welcome to the Ever Spark finance bot.\n\n' +
      'To use it, link your ERP account:\n' +
      '1. Open the ERP → Settings → Telegram.\n' +
      '2. Generate a link code.\n' +
      '3. Send it here as:  /link <code>\n\n' +
      'Once linked you can raise payment requests with /pay, check them with /status, ' +
      'and approve requests from inline buttons.\n\n' +
      'To add a receipt or bank screenshot to a request, send the photo or file with its ' +
      'reference in the caption, e.g. "PR-2026-000014 receipt" — here or in the company group.'
    )
  })

  // ── /link <code> — open to everyone (performs the mapping) ─────────────────
  bot.command('link', async (ctx) => {
    const tgId = ctx.from?.id
    if (!tgId) return
    if (isGroupChat(ctx.chat.type)) {
      await ctx.reply('Send /link with your code to me in a private chat, not in the group.',
        { reply_markup: privateChatButton(ctx) })
      return
    }
    const code = (ctx.match ?? '').trim().toUpperCase()
    if (!code) {
      await ctx.reply('Usage: /link <code>. Generate a code in the ERP under Settings → Telegram.')
      return
    }

    const db = admin()
    const { data: row } = await db
      .from('telegram_link_codes')
      .select('*')
      .eq('code', code)
      .eq('used', false)
      .maybeSingle()

    if (!row || new Date(row.expires_at).getTime() < Date.now()) {
      await ctx.reply('That code is invalid or has expired. Generate a fresh one in the ERP.')
      return
    }

    const { error } = await db.from('profiles').update({ telegram_user_id: tgId }).eq('id', row.user_id)
    if (error) {
      await ctx.reply('This Telegram account is already linked to another profile, or linking failed.')
      return
    }
    await db.from('telegram_link_codes').update({ used: true }).eq('id', row.id)
    await ctx.reply('✅ Your Telegram is now linked. Try /pay to raise a payment request.')
  })

  // ── Linkage gate: ignore everyone else who isn't linked ───────────────────
  bot.use(async (ctx, next) => {
    const tgId = ctx.from?.id
    if (!tgId) return
    const profile = await resolveProfile(tgId)
    if (!profile) {
      // Only answer button taps / messages; stay quiet otherwise.
      if (ctx.callbackQuery) await ctx.answerCallbackQuery('Link your ERP account first (/start).')
      else if (ctx.message && isGroupChat(ctx.chat?.type)) {
        await ctx.reply('Your Telegram is not linked to the ERP yet. Open a private chat with me and send /start.',
          { reply_markup: privateChatButton(ctx), reply_parameters: { message_id: ctx.message.message_id } })
      } else if (ctx.message) await ctx.reply('Your Telegram is not linked yet. Send /start to learn how.')
      return
    }
    ctx.profile = profile
    await next()
  })

  // ── Group-only commands: link / unlink this group ─────────────────────────
  bot.command(['linkgroup', 'unlinkgroup'], async (ctx) => {
    if (!isGroupChat(ctx.chat.type)) {
      await ctx.reply('Send this inside the company Telegram group.')
      return
    }
    if (!GROUP_ADMIN_ROLES.includes(ctx.profile!.role)) {
      await ctx.reply('Only an admin or the finance manager can link or unlink this group.')
      return
    }
    const db = admin()
    if (ctx.message?.text?.startsWith('/unlinkgroup')) {
      await db.from('telegram_groups').delete().eq('chat_id', ctx.chat.id)
      await ctx.reply('This group is no longer linked to the ERP. I will ignore files posted here.')
      return
    }
    const { error } = await db.from('telegram_groups').upsert(
      { chat_id: ctx.chat.id, title: 'title' in ctx.chat ? ctx.chat.title : null, linked_by: ctx.profile!.id },
      { onConflict: 'chat_id' }
    )
    if (error) { await ctx.reply(`Could not link this group: ${error.message}`); return }
    await ctx.reply(
      '✅ This group is linked to the ERP.\n\n' +
      '• Post a receipt, invoice or bank screenshot with the request reference in the caption ' +
      '(e.g. "PR-2026-000014 receipt") and I will attach it to that request and file it to Drive.\n' +
      '• I will post here when a payment is paid, asking for the receipt.\n' +
      '• Requests, approvals and amounts stay in private chats.'
    )
  })

  // ── In groups, personal commands move to the private chat ─────────────────
  bot.command(['pay', 'declare', 'status', 'cancel', 'skip'], async (ctx, next) => {
    if (!isGroupChat(ctx.chat.type)) return next()
    await ctx.reply('Use that in a private chat with me, so your requests stay private.',
      { reply_markup: privateChatButton(ctx), reply_parameters: { message_id: ctx.msgId! } })
  })

  // ── /cancel — abort an in-progress flow ───────────────────────────────────
  bot.command('cancel', async (ctx) => {
    ctx.session.pay = undefined
    ctx.session.awaitingReason = undefined
    ctx.session.awaitingReply = undefined
    clearFlows(ctx)
    await ctx.reply('Cancelled.')
  })

  // ── /pay — start the request flow ─────────────────────────────────────────
  bot.command('pay', async (ctx) => {
    ctx.session.awaitingReply = undefined
    clearFlows(ctx)
    ctx.session.pay = { step: 'amount' }
    await ctx.reply('How much is the payment, in ETB? (e.g. 12500)')
  })

  // ── /declare — a payment made without a receipt ───────────────────────────
  bot.command('declare', async (ctx) => {
    await startDeclare(ctx)
  })

  // ── /status — list the requester's open requests ──────────────────────────
  bot.command('status', async (ctx) => {
    const profile = ctx.profile!
    const { data } = await admin()
      .from('payment_requests')
      .select('reference, amount, currency, status, purpose')
      .eq('requester_id', profile.id)
      .not('status', 'in', '(paid,posted,rejected,cancelled)')
      .order('created_at', { ascending: false })
      .limit(10)

    if (!data?.length) {
      await ctx.reply('You have no open payment requests.')
      return
    }
    const lines = data.map((r) =>
      `• ${r.reference} — ${formatETB(Number(r.amount), r.currency)} — ${PAYMENT_STATUS_LABELS[r.status as keyof typeof PAYMENT_STATUS_LABELS]}\n  ${r.purpose}`
    )
    await ctx.reply(`Your open requests:\n\n${lines.join('\n\n')}`)
  })

  // ── /skip — skip the project step or the document step ────────────────────
  bot.command('skip', async (ctx) => {
    if (ctx.session.receipt) { await receiptSkip(ctx); return }
    if (ctx.session.declare) { await declareSkip(ctx); return }
    const st = ctx.session.settle
    if (st) {
      if (st.step === 'proof' && st.hasProof) { await settleNext(ctx); return }
      if (st.step === 'proof') {
        await ctx.reply('A bank screenshot (or other proof of payment) is required before marking it paid. Send it, or /cancel.')
        return
      }
      if (st.step === 'ftref') { st.transactionRef = null; await settleNext(ctx); return }
      if (st.step === 'bank') { await ctx.reply('Choose the account it was paid from on the buttons above, or /cancel.'); return }
      await ctx.reply(st.step === 'bpv' ? 'The BPV / cheque number is required for payments over 30,000 ETB.' : 'The withholding receipt number is required.')
      return
    }

    const pay = ctx.session.pay
    if (pay?.step === 'project') {
      pay.projectId = null
      pay.step = 'document'
      await ctx.reply('Send a photo or file of the proforma / receipt, or /skip to submit without one.')
      return
    }
    if (pay?.step === 'document') {
      await submitRequest(bot, ctx)
      return
    }
    await ctx.reply('Nothing to skip.')
  })

  // ── Inline button callbacks ───────────────────────────────────────────────
  bot.on('callback_query:data', async (ctx) => {
    const data = ctx.callbackQuery.data

    // Declaration: category, project, confirm
    if (data.startsWith('dcr:') || data.startsWith('dcproj:') || data.startsWith('dcok:')) {
      await ctx.answerCallbackQuery()
      await declareButton(ctx, data)
      return
    }

    // Declaration approvals: dc:<action>:<id>
    if (data.startsWith('dc:')) {
      const [, action, id] = data.split(':')
      await handleDeclarationCallback(ctx, action as DeclarationAction, id)
      return
    }

    // VAT choice while recording a receipt
    if (data.startsWith('rcptvat:')) {
      const rf = ctx.session.receipt
      await ctx.answerCallbackQuery()
      if (!rf || rf.step !== 'vat' || rf.base == null) return
      await finishReceipt(ctx, data === 'rcptvat:std' ? standardVat(rf.base) : 0)
      return
    }

    // Project chosen during the /pay flow
    if (data.startsWith('payproj:')) {
      const pay = ctx.session.pay
      if (!pay || pay.step !== 'project') { await ctx.answerCallbackQuery(); return }
      const value = data.slice('payproj:'.length)
      pay.projectId = value === 'skip' ? null : value
      pay.step = 'document'
      await ctx.answerCallbackQuery()
      await ctx.reply('Send a photo or file of the proforma / receipt, or /skip to submit without one.')
      return
    }

    // Account chosen while marking a payment paid
    if (data.startsWith('paybank:')) {
      const st = ctx.session.settle
      if (!st || st.step !== 'bank') { await ctx.answerCallbackQuery(); return }
      st.bankAccountId = data.slice('paybank:'.length)
      await ctx.answerCallbackQuery()
      await settleNext(ctx)
      return
    }

    // Approval actions: fin:<action>:<requestId>
    if (data.startsWith('fin:')) {
      const [, action, requestId] = data.split(':')
      if (action === 'reply') {
        await startReply(ctx, requestId)
        return
      }
      if (action === 'pay') {
        await startSettle(ctx, requestId)
        return
      }
      if (action === 'rcpt') {
        await ctx.answerCallbackQuery()
        await startReceipt(ctx, requestId)
        return
      }
      if (action === 'decl') {
        await ctx.answerCallbackQuery()
        await startDeclare(ctx, requestId)
        return
      }
      await handleApprovalCallback(ctx, action as PaymentAction, requestId)
      return
    }

    await ctx.answerCallbackQuery()
  })

  // ── Text messages — drive the amount/purpose steps and reason replies ─────
  bot.on('message:text', async (ctx) => {
    // Conversations (/pay steps, reasons, answers) only happen in private chats.
    if (ctx.chat.type !== 'private') return
    // A pending reject/clarify reason takes priority.
    const ar = ctx.session.awaitingReason
    if (ar) {
      ctx.session.awaitingReason = undefined
      await runApproverAction(ctx, ar.action, ar.requestId, ctx.message.text, ar)
      return
    }

    // A declaration rejection reason.
    const adr = ctx.session.awaitingDcReason
    if (adr) {
      ctx.session.awaitingDcReason = undefined
      await runDeclarationAction(ctx, 'reject', adr.id, ctx.message.text.trim(), adr)
      return
    }

    // /declare steps.
    if (ctx.session.declare) {
      await declareText(ctx, ctx.message.text.trim())
      return
    }

    // A pending clarification answer comes next.
    if (ctx.session.awaitingReply) {
      await sendReply(ctx, ctx.message.text)
      return
    }

    // Receipt details, typed from the photo.
    if (ctx.session.receipt) {
      await receiptText(ctx, ctx.message.text.trim())
      return
    }

    // Mark paid: the typed references.
    const st = ctx.session.settle
    if (st) {
      const text = ctx.message.text.trim()
      if (st.step === 'proof') {
        await ctx.reply('First send the bank screenshot as a photo or file (or /skip if it is already attached).')
        return
      }
      if (st.step === 'bank') {
        await ctx.reply('Tap the account it was paid from on the buttons above, or /cancel.')
        return
      }
      if (st.step === 'ftref') st.transactionRef = text
      else if (st.step === 'bpv') st.bpv = text
      else if (st.step === 'wht') st.wht = text
      await settleNext(ctx)
      return
    }

    const pay = ctx.session.pay
    if (!pay) return

    if (pay.step === 'amount') {
      const amount = Number(ctx.message.text.replace(/[, ]/g, ''))
      if (!amount || amount <= 0) { await ctx.reply('Please send a valid amount, e.g. 12500.'); return }
      pay.amount = amount
      pay.step = 'purpose'
      await ctx.reply('What is this payment for?')
      return
    }

    if (pay.step === 'purpose') {
      pay.purpose = ctx.message.text.trim()
      pay.step = 'project'
      const keyboard = await projectKeyboard()
      await ctx.reply('Which project is this for? (or Skip)', { reply_markup: keyboard })
      return
    }
  })

  // ── Photo / document during the document step ─────────────────────────────
  bot.on(['message:photo', 'message:document'], async (ctx) => {
    if (isGroupChat(ctx.chat.type)) {
      await attachByReference(bot, ctx)
      return
    }

    // /declare evidence photo.
    const df = ctx.session.declare
    if (df) {
      if (df.step !== 'evidence') {
        await ctx.reply('Answer the current question first (or /cancel).')
        return
      }
      const fileId = ctx.message.photo?.at(-1)?.file_id ?? ctx.message.document?.file_id
      const fileName = ctx.message.document?.file_name ?? `declaration-${Date.now()}.jpg`
      try {
        df.evidencePath = await uploadTelegramFile(bot, fileId!, fileName, df.paymentRequestId ?? 'unassigned', ctx.profile!.id)
        df.evidenceName = fileName
      } catch {
        await ctx.reply('I could not save that photo. Send it again, or /skip.')
        return
      }
      df.step = 'confirm'
      await declareAsk(ctx)
      return
    }

    // Receipt photo.
    const rf = ctx.session.receipt
    if (rf) {
      if (rf.step !== 'photo') {
        await ctx.reply('The receipt photo is already saved. Type the requested detail, or /cancel.')
        return
      }
      const fileId = ctx.message.photo?.at(-1)?.file_id ?? ctx.message.document?.file_id
      const fileName = ctx.message.document?.file_name ?? `${rf.reference}-receipt-${Date.now()}.jpg`
      try {
        const path = await uploadTelegramFile(bot, fileId!, fileName, rf.requestId, ctx.profile!.id)
        rf.documentId = await attachDocument({
          requestId: rf.requestId, kind: 'receipt', url: path, fileName, uploadedBy: ctx.profile!.id,
          mimeType: ctx.message.document?.mime_type ?? (ctx.message.photo ? 'image/jpeg' : null),
        })
        rf.photo = { fileId: fileId!, isDocument: !ctx.message.photo }
      } catch {
        await ctx.reply('I could not save that file. Please send it again.')
        return
      }
      rf.step = 'number'
      await receiptAsk(ctx)
      return
    }

    // Mark paid: the bank screenshot.
    const st = ctx.session.settle
    if (st) {
      if (st.step !== 'proof') {
        await ctx.reply('Proof is already attached. Type the requested number, or /cancel.')
        return
      }
      const fileId = ctx.message.photo?.at(-1)?.file_id ?? ctx.message.document?.file_id
      const fileName = ctx.message.document?.file_name ?? `${st.reference}-bank-${Date.now()}.jpg`
      try {
        const path = await uploadTelegramFile(bot, fileId!, fileName, st.requestId, ctx.profile!.id)
        await attachDocument({
          requestId: st.requestId, kind: 'bank_screenshot', url: path, fileName, uploadedBy: ctx.profile!.id,
          mimeType: ctx.message.document?.mime_type ?? (ctx.message.photo ? 'image/jpeg' : null),
        })
      } catch {
        await ctx.reply('I could not save that file. Please send it again.')
        return
      }
      st.hasProof = true
      await settleNext(ctx)
      return
    }

    // Supporting file for a clarification answer; a caption is the answer.
    const ar = ctx.session.awaitingReply
    if (ar) {
      const fileId = ctx.message.photo?.at(-1)?.file_id ?? ctx.message.document?.file_id
      const fileName = ctx.message.document?.file_name ?? `telegram-${Date.now()}.jpg`
      try {
        const path = await uploadTelegramFile(bot, fileId!, fileName, ar.requestId, ctx.profile!.id)
        await attachDocument({ requestId: ar.requestId, kind: 'other', url: path, fileName, uploadedBy: ctx.profile!.id })
        ar.attached += 1
      } catch {
        await ctx.reply('I could not save that file. Try again, or send your answer as text.')
        return
      }
      const caption = ctx.message.caption?.trim()
      if (caption) await sendReply(ctx, caption)
      else await ctx.reply(`📎 Attached to ${ar.reference}. Now send your answer as a text message (or /cancel).`)
      return
    }

    const pay = ctx.session.pay
    if (pay?.step === 'document') {
      await submitRequest(bot, ctx)
      return
    }
    if (pay) return // mid-/pay on another step: ignore stray files

    // Otherwise: a file for an existing request, named in the caption.
    if (findReferences(ctx.message.caption).length) {
      await attachByReference(bot, ctx)
      return
    }
    await ctx.reply('To add this to a payment request, send it again with the reference in the caption, e.g. "PR-2026-000014 receipt".')
  })

  bot.catch((err) => {
    console.error('Telegram bot error:', err)
  })

  await bot.init()
  return bot
}

// ── Helpers that need the bot or ctx ────────────────────────────────────────

/** A button that opens a private chat with the bot. */
function privateChatButton(ctx: BotContext): InlineKeyboard {
  return new InlineKeyboard().url('Open private chat', `https://t.me/${ctx.me.username}`)
}

/**
 * A photo or file whose caption names a payment request ("PR-2026-000014
 * receipt"): attach it to that request and file it to Drive. Works in private
 * chats and in linked groups. Replies to the message so the group can see it
 * landed; no amounts are posted.
 */
async function attachByReference(bot: Bot<BotContext>, ctx: BotContext) {
  const msg = ctx.message!
  const replyTo = { reply_parameters: { message_id: msg.message_id } }
  const inGroup = isGroupChat(ctx.chat?.type)
  const refs = findReferences(msg.caption)
  if (!refs.length) return
  if (refs.length > 1) {
    await ctx.reply(`That caption names ${refs.length} requests. Post the file once per request, with one reference each.`, replyTo)
    return
  }

  const db = admin()
  if (inGroup) {
    const { data: linked } = await db.from('telegram_groups').select('chat_id').eq('chat_id', ctx.chat!.id).maybeSingle()
    if (!linked) {
      await ctx.reply('This group is not linked to the ERP yet, so I did not save that. An admin or the finance manager can send /linkgroup here.', replyTo)
      return
    }
  }

  const ref = refs[0]
  const { data: pr } = await db
    .from('payment_requests')
    .select('id, reference, status, category, requester_id, project:projects(lead_id)')
    .eq('reference', ref)
    .maybeSingle()
  if (!pr) {
    await ctx.reply(`I could not find ${ref}. Check the reference and post it again.`, replyTo)
    return
  }

  // Only purchases are shared in the group; anything else stays private.
  if (inGroup && (pr.category ?? 'purchase') !== 'purchase') {
    await ctx.reply(`Not saved here. Send files for ${ref} to me in a private chat.`,
      { ...replyTo, reply_markup: privateChatButton(ctx) })
    return
  }

  const profile = ctx.profile!
  const project = (Array.isArray(pr.project) ? pr.project[0] : pr.project) as { lead_id: string | null } | null
  const allowed = canAttachTo(profile, { requester_id: pr.requester_id, status: pr.status, project_lead_id: project?.lead_id })
  if (!allowed.ok) {
    await ctx.reply(`Not saved to ${ref}: ${allowed.reason}.`, replyTo)
    return
  }

  const kind = guessDocKind(msg.caption ?? '', { isFinance: FINANCE_ROLES.includes(profile.role), status: pr.status })
  const fileId = msg.photo?.at(-1)?.file_id ?? msg.document?.file_id
  const fileName = msg.document?.file_name ?? `${ref}-${kind}-${Date.now()}.jpg`
  let documentId: string
  try {
    const path = await uploadTelegramFile(bot, fileId!, fileName, pr.id, profile.id)
    documentId = await attachDocument({ requestId: pr.id, kind, url: path, fileName, uploadedBy: profile.id, mimeType: msg.document?.mime_type ?? (msg.photo ? 'image/jpeg' : null) })
  } catch {
    await ctx.reply(`I could not save that file to ${ref}. Please try again.`, replyTo)
    return
  }

  // A supplier receipt from the requester or finance: collect its numbers in
  // the private chat (unless they are busy with another step there).
  const s = ctx.session
  const busy = !!(s.pay || s.settle || s.awaitingReply || s.awaitingReason || s.receipt)
  const canRecord = kind === 'receipt' && RECEIPT_STATUSES.includes(pr.status)
    && (profile.id === pr.requester_id || FINANCE_ROLES.includes(profile.role))
  if (canRecord && !busy) {
    await ctx.reply(`📎 Saved to ${ref} as Receipt.` + (inGroup ? ' I have sent you a private message to record its details.' : ''), replyTo)
    await startReceipt(ctx, pr.id, {
      documentId,
      photo: { fileId: fileId!, isDocument: !msg.photo },
      fromGroup: inGroup ? { chatId: ctx.chat!.id, messageId: msg.message_id } : undefined,
    })
    return
  }
  await ctx.reply(
    `📎 Saved to ${ref} as ${DOCUMENT_KIND_LABELS[kind]}.` +
    (kind === 'receipt' ? ' Finance will record the receipt number.' : ''),
    replyTo
  )
}

/** Abandon any half-finished conversation. */
function clearFlows(ctx: BotContext) {
  const s = ctx.session
  s.pay = undefined
  s.awaitingReason = undefined
  s.awaitingReply = undefined
  s.settle = undefined
  s.receipt = undefined
  s.declare = undefined
  s.awaitingDcReason = undefined
}

// ── /declare: payment without a receipt ─────────────────────────────────────
const DECLARE_REASONS: [string, string][] = [
  ['casual_labour', 'Casual labour'],
  ['local_transport', 'Local transport'],
  ['site_fee', 'Site / community fee'],
  ['loading', 'Loading / unloading'],
  ['other', 'Other'],
]

async function startDeclare(ctx: BotContext, paymentRequestId?: string) {
  const profile = ctx.profile!
  const db = admin()
  const { data: tax } = await db.from('tax_settings').select('declaration_limit').maybeSingle()
  const limit = Number(tax?.declaration_limit ?? 3000)

  let linked: { id: string; reference: string; project_id: string | null; projectName: string | null } | null = null
  if (paymentRequestId) {
    const { data: pr } = await db.from('payment_requests')
      .select('id, reference, status, requester_id, project_id, project:projects(name)')
      .eq('id', paymentRequestId).maybeSingle()
    if (!pr) { await dm(ctx, 'Request not found.'); return }
    if (profile.id !== pr.requester_id && !FINANCE_ROLES.includes(profile.role)) {
      await dm(ctx, `Only the requester or finance can declare for ${pr.reference}.`)
      return
    }
    const project = (Array.isArray(pr.project) ? pr.project[0] : pr.project) as { name: string } | null
    linked = { id: pr.id, reference: pr.reference, project_id: pr.project_id, projectName: project?.name ?? null }
  }

  clearFlows(ctx)
  ctx.session.declare = {
    step: 'amount',
    limit,
    paymentRequestId: linked?.id ?? null,
    reference: linked?.reference ?? null,
    projectId: linked?.project_id ?? null,
    projectName: linked?.projectName ?? null,
  }
  await dm(ctx,
    `📝 Declare a payment made without a receipt${linked ? ` (for ${linked.reference})` : ''}.\n` +
    `Up to ${formatETB(limit)}. Larger payments need a GM-approved memo on the web app.\n` +
    `/cancel at any time.`)
  await declareAsk(ctx)
}

async function declareAsk(ctx: BotContext) {
  const df = ctx.session.declare!
  switch (df.step) {
    case 'amount': await dm(ctx, 'How much did you pay (ETB)?'); return
    case 'payee': await dm(ctx, 'Who did you pay? Their full name.'); return
    case 'phone': await dm(ctx, 'Their phone number? /skip if you do not have it.'); return
    case 'category': {
      const kb = new InlineKeyboard()
      DECLARE_REASONS.forEach(([v, l], i) => { kb.text(l, `dcr:${v}`); if (i % 2 === 1) kb.row() })
      await dm(ctx, 'What kind of payment was it?', { reply_markup: kb })
      return
    }
    case 'reason': await dm(ctx, 'What exactly was it for? e.g. "Unloading 40 bags of cement at Bole site".'); return
    case 'place': await dm(ctx, 'Where was it paid? /skip to leave blank.'); return
    case 'date': await dm(ctx, 'Date paid, Gregorian (DD/MM/YYYY)? /skip for today.'); return
    case 'project':
      await dm(ctx, 'Which project is it for?', { reply_markup: await projectKeyboard('dcproj') })
      return
    case 'evidence':
      await dm(ctx, 'Send a photo as evidence (e.g. the payee signing a note, or the work done), or /skip.')
      return
    case 'confirm': {
      const label = DECLARE_REASONS.find(([v]) => v === df.category)?.[1] ?? df.category
      const summary = [
        `Please check:`,
        ``,
        `${formatETB(df.amount!)} paid to ${df.payee}${df.phone ? ` (${df.phone})` : ''}`,
        `For: ${label} — ${df.reason}`,
        `Date: ${df.date}${df.place ? ` · ${df.place}` : ''}`,
        `Project: ${df.projectName ?? 'not project related'}`,
        df.reference ? `Payment request: ${df.reference}` : '',
        `Evidence photo: ${df.evidencePath ? 'yes' : 'none'}`,
      ].filter(Boolean).join('\n')
      await dm(ctx, summary, {
        reply_markup: new InlineKeyboard().text('✅ Submit', 'dcok:yes').text('✖ Cancel', 'dcok:no'),
      })
      return
    }
  }
}

/** After the project question (or when it is already known), ask for evidence. */
function afterDate(df: DeclareFlow) {
  df.step = df.paymentRequestId || df.projectId ? 'evidence' : 'project'
}

async function declareText(ctx: BotContext, text: string) {
  const df = ctx.session.declare!
  switch (df.step) {
    case 'amount': {
      const amount = parseAmount(text)
      if (amount == null || amount <= 0) { await dm(ctx, 'Type the amount as a number, e.g. 1500.'); return }
      if (amount > df.limit) {
        await dm(ctx, `That is over the ${formatETB(df.limit)} limit for payments without a receipt. Get a receipt, or ask the GM for a memo on the web app. Type a smaller amount or /cancel.`)
        return
      }
      df.amount = amount
      df.step = 'payee'
      break
    }
    case 'payee':
      if (text.length < 3) { await dm(ctx, 'Type the full name of the person you paid.'); return }
      df.payee = text
      df.step = 'phone'
      break
    case 'phone': {
      const phone = text.replace(/[\s-]/g, '')
      if (!/^\+?\d{9,13}$/.test(phone)) { await dm(ctx, 'Type a phone number like 0911234567, or /skip.'); return }
      df.phone = phone
      df.step = 'category'
      break
    }
    case 'category':
      await dm(ctx, 'Tap one of the buttons above.')
      return
    case 'reason':
      if (text.length < 5) { await dm(ctx, 'Say a little more about what it was for.'); return }
      df.reason = text
      df.step = 'place'
      break
    case 'place':
      df.place = text
      df.step = 'date'
      break
    case 'date': {
      const date = parseReceiptDate(text, addisToday())
      if (!date) { await dm(ctx, 'Type the date as DD/MM/YYYY (Gregorian), or /skip for today.'); return }
      df.date = date
      afterDate(df)
      break
    }
    case 'project':
    case 'confirm':
      await dm(ctx, 'Tap one of the buttons above.')
      return
    case 'evidence':
      await dm(ctx, 'Send a photo, or /skip.')
      return
  }
  await declareAsk(ctx)
}

async function declareSkip(ctx: BotContext) {
  const df = ctx.session.declare!
  if (df.step === 'phone') { df.phone = null; df.step = 'category' }
  else if (df.step === 'place') { df.place = null; df.step = 'date' }
  else if (df.step === 'date') { df.date = addisToday(); afterDate(df) }
  else if (df.step === 'evidence') { df.step = 'confirm' }
  else { await dm(ctx, 'This one is needed. Answer it, or /cancel.'); return }
  await declareAsk(ctx)
}

async function declareButton(ctx: BotContext, data: string) {
  const df = ctx.session.declare
  if (!df) return
  if (data.startsWith('dcr:') && df.step === 'category') {
    df.category = data.slice(4)
    df.step = 'reason'
  } else if (data.startsWith('dcproj:') && df.step === 'project') {
    const id = data.slice(7)
    if (id === 'skip') { df.projectId = null; df.projectName = null }
    else {
      const { data: p } = await admin().from('projects').select('id, name').eq('id', id).maybeSingle()
      df.projectId = p?.id ?? null
      df.projectName = p?.name ?? null
    }
    df.step = 'evidence'
  } else if (data === 'dcok:no' && df.step === 'confirm') {
    ctx.session.declare = undefined
    await dm(ctx, 'Cancelled. Nothing was submitted.')
    return
  } else if (data === 'dcok:yes' && df.step === 'confirm') {
    await submitDeclaration(ctx)
    return
  } else {
    return // stale button
  }
  await declareAsk(ctx)
}

async function submitDeclaration(ctx: BotContext) {
  const df = ctx.session.declare!
  ctx.session.declare = undefined
  const result = await createDeclaration({
    declaredBy: ctx.profile!.id,
    paymentRequestId: df.paymentRequestId ?? null,
    projectId: df.projectId ?? null,
    paymentDate: df.date ?? addisToday(),
    amount: df.amount!,
    payeeName: df.payee!,
    payeePhone: df.phone ?? null,
    place: df.place ?? null,
    reasonCategory: df.category as DeclarationReasonType,
    reason: df.reason!,
    evidencePath: df.evidencePath ?? null,
    evidenceName: df.evidenceName ?? null,
  })
  if (!result.ok) {
    await dm(ctx, `Not submitted: ${result.error}\nStart again with /declare.`)
    return
  }
  const dc = result.data
  await dm(ctx,
    `📝 ${dc.reference} submitted: ${formatETB(dc.amount)} to ${dc.payee_name}.\n` +
    `It goes to the project lead (or your line manager) to approve, then finance to accept.` +
    (dc.possible_split ? `\n⚠️ You already declared a payment to the same person today; it is flagged as a possible split.` : ''))
}

/** Lead / finance tapped a button on a declaration. */
async function handleDeclarationCallback(ctx: BotContext, action: DeclarationAction, id: string) {
  if (action === 'reject') {
    clearFlows(ctx)
    ctx.session.awaitingDcReason = {
      id,
      chatId: ctx.chat?.id ?? 0,
      messageId: ctx.callbackQuery?.message?.message_id ?? 0,
    }
    await ctx.answerCallbackQuery()
    await ctx.reply('Send a short reason for rejecting this declaration.')
    return
  }
  await runDeclarationAction(ctx, action, id)
}

async function runDeclarationAction(ctx: BotContext, action: DeclarationAction, id: string, reason?: string, origin?: AwaitingDcReason) {
  const profile = ctx.profile!
  const result = await actOnDeclaration({ id, actorId: profile.id, actorRole: profile.role, action, reason: reason ?? null })
  if (!result.ok) {
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: result.error.slice(0, 190), show_alert: true })
    else await ctx.reply(result.error)
    return
  }
  const dc = result.data
  const verb = action === 'lead_approve' ? `✅ Approved by ${profile.name}`
    : action === 'accept' ? `✅ Accepted by ${profile.name}`
    : `❌ Rejected by ${profile.name}${reason ? ` — ${reason}` : ''}`
  const text = `${dc.reference} — ${formatETB(dc.amount)} to ${dc.payee_name}\n\n${verb}`
  try {
    if (ctx.callbackQuery?.message) await ctx.editMessageText(text)
    else if (origin?.chatId && origin.messageId) await ctx.api.editMessageText(origin.chatId, origin.messageId, text)
  } catch {
    /* too old to edit */
  }
  if (ctx.callbackQuery) await ctx.answerCallbackQuery('Done')
  else await ctx.reply(text)
}

// ── Supplier receipt flow ───────────────────────────────────────────────────
const RECEIPT_STATUSES = ['approved', 'processing', 'paid', 'posted']

/** Send to the person's private chat (the receipt flow always runs there). */
async function dm(ctx: BotContext, text: string, extra: Record<string, unknown> = {}) {
  try {
    await ctx.api.sendMessage(ctx.from!.id, text, extra)
  } catch {
    /* they may have blocked the bot */
  }
}

/** Start recording a supplier receipt for a request (button, or a captioned photo). */
async function startReceipt(
  ctx: BotContext,
  requestId: string,
  opts: { documentId?: string; photo?: ReceiptFlow['photo']; fromGroup?: ReceiptFlow['fromGroup'] } = {}
) {
  const profile = ctx.profile!
  const { data: pr } = await admin()
    .from('payment_requests')
    .select('id, reference, purpose, status, category, amount, requester_id, vendor:vendors(name, tin)')
    .eq('id', requestId)
    .maybeSingle()
  if (!pr) { await dm(ctx, 'Request not found.'); return }
  if (profile.id !== pr.requester_id && !FINANCE_ROLES.includes(profile.role)) {
    await dm(ctx, `Only the requester or finance can record the receipt for ${pr.reference}.`)
    return
  }
  if (!RECEIPT_STATUSES.includes(pr.status)) {
    await dm(ctx, `${pr.reference} is ${pr.status}: receipts are recorded once it is approved.`)
    return
  }
  const vendor = (Array.isArray(pr.vendor) ? pr.vendor[0] : pr.vendor) as { name: string; tin: string | null } | null
  ctx.session.pay = undefined
  ctx.session.settle = undefined
  ctx.session.awaitingReply = undefined
  ctx.session.awaitingReason = undefined
  ctx.session.receipt = {
    requestId: pr.id,
    reference: pr.reference,
    purpose: pr.purpose,
    category: pr.category ?? 'purchase',
    paidAmount: Number(pr.amount),
    step: opts.documentId ? 'number' : 'photo',
    documentId: opts.documentId ?? null,
    photo: opts.photo,
    fromGroup: opts.fromGroup,
    supplierDefault: vendor?.name ?? null,
    tinDefault: vendor?.tin ?? null,
  }
  await receiptAsk(ctx)
}

/** Ask for whatever the current step needs. */
async function receiptAsk(ctx: BotContext) {
  const rf = ctx.session.receipt!
  const head = `🧾 ${rf.reference} — `
  switch (rf.step) {
    case 'photo':
      await dm(ctx, `${head}send a clear photo (or PDF) of the supplier receipt. /cancel to stop.`)
      return
    case 'number':
      await dm(ctx, `${head}type the receipt number exactly as printed.`)
      return
    case 'supplier':
      await dm(ctx, rf.supplierDefault
        ? `Supplier name? /skip to use "${rf.supplierDefault}".`
        : 'Supplier name, as printed on the receipt?')
      return
    case 'tin':
      await dm(ctx, `Supplier TIN (10 digits)?${rf.tinDefault ? ` /skip to use ${rf.tinDefault}.` : ' /skip if it is not on the receipt.'}`)
      return
    case 'date':
      await dm(ctx, 'Receipt date in the Gregorian calendar (DD/MM/YYYY)? /skip for today.')
      return
    case 'base':
      await dm(ctx, 'Amount before VAT (ETB)? If the receipt shows no VAT, type the total.')
      return
    case 'vat': {
      const std = standardVat(rf.base ?? 0)
      await dm(ctx, 'VAT on the receipt? Tap a button or type the amount.', {
        reply_markup: new InlineKeyboard()
          .text(`15% = ${formatETB(std)}`, 'rcptvat:std')
          .text('No VAT', 'rcptvat:none'),
      })
      return
    }
  }
}

async function receiptText(ctx: BotContext, text: string) {
  const rf = ctx.session.receipt!
  switch (rf.step) {
    case 'photo':
      await dm(ctx, 'First send the receipt photo (or /cancel).')
      return
    case 'number':
      if (!text || text.length > 40) { await dm(ctx, 'Type the receipt number (up to 40 characters).'); return }
      rf.number = text
      rf.step = 'supplier'
      break
    case 'supplier':
      if (text.length < 2) { await dm(ctx, 'Type the supplier name.'); return }
      rf.supplier = text
      rf.step = 'tin'
      break
    case 'tin': {
      const tin = parseTin(text)
      if (!tin) { await dm(ctx, 'A TIN is 10 digits, e.g. 0012345678. Type it again, or /skip.'); return }
      rf.tin = tin
      rf.step = 'date'
      break
    }
    case 'date': {
      const date = parseReceiptDate(text, addisToday())
      if (!date) { await dm(ctx, 'Type the date as DD/MM/YYYY (Gregorian), e.g. 05/12/2026, or /skip for today.'); return }
      rf.date = date
      rf.step = 'base'
      break
    }
    case 'base': {
      const base = parseAmount(text)
      if (base == null || base <= 0) { await dm(ctx, 'Type the amount as a number, e.g. 10434.78'); return }
      rf.base = base
      rf.step = 'vat'
      break
    }
    case 'vat': {
      const vat = parseAmount(text)
      if (vat == null || vat > (rf.base ?? 0)) { await dm(ctx, 'Type the VAT amount as a number (0 if none), or tap a button.'); return }
      await finishReceipt(ctx, vat)
      return
    }
  }
  await receiptAsk(ctx)
}

async function receiptSkip(ctx: BotContext) {
  const rf = ctx.session.receipt!
  if (rf.step === 'supplier' && rf.supplierDefault) { rf.supplier = rf.supplierDefault; rf.step = 'tin' }
  else if (rf.step === 'tin') { rf.tin = rf.tinDefault ?? null; rf.step = 'date' }
  else if (rf.step === 'date') { rf.date = addisToday(); rf.step = 'base' }
  else if (rf.step === 'vat') { await finishReceipt(ctx, 0); return }
  else { await dm(ctx, 'This one is needed. Type it, or /cancel.'); return }
  await receiptAsk(ctx)
}

/** Save the receipt, confirm, and share it in the group (purchases only). */
async function finishReceipt(ctx: BotContext, vat: number) {
  const rf = ctx.session.receipt!
  ctx.session.receipt = undefined
  const result = await addSupplierReceipt({
    requestId: rf.requestId,
    actorId: ctx.profile!.id,
    supplierName: rf.supplier!,
    supplierTin: rf.tin ?? null,
    receiptNumber: rf.number!,
    receiptDate: rf.date ?? addisToday(),
    amountBeforeVat: rf.base!,
    vatAmount: vat,
    documentId: rf.documentId ?? null,
  })
  if (!result.ok) {
    // Keep the photo; let them correct the details (e.g. a mistyped number).
    ctx.session.receipt = { ...rf, step: 'number' }
    await dm(ctx, `Not recorded: ${result.error}\nThe photo is kept. Type the receipt number again to correct it, or /cancel.`)
    return
  }
  const line = receiptLine({ supplier: rf.supplier!, number: rf.number!, base: rf.base!, vat })
  const warn = amountMismatch(rf.base! + vat, rf.paidAmount)
  await dm(ctx, `✅ Receipt recorded on ${rf.reference}\n${line}${warn ? `\n\n${warn}` : ''}`)

  if (rf.category !== 'purchase') return
  try {
    const who = ctx.profile!.name
    if (rf.fromGroup) {
      await ctx.api.sendMessage(rf.fromGroup.chatId, `🧾 Recorded: ${line}`,
        { reply_parameters: { message_id: rf.fromGroup.messageId, allow_sending_without_reply: true } })
      return
    }
    const { data: groups } = await admin().from('telegram_groups').select('chat_id')
    const caption = `🧾 Supplier receipt for ${rf.reference} — ${rf.purpose}\n${line}\nFrom ${who}`
    for (const g of groups ?? []) {
      const chat = Number(g.chat_id)
      if (rf.photo?.isDocument) await ctx.api.sendDocument(chat, rf.photo.fileId, { caption })
      else if (rf.photo) await ctx.api.sendPhoto(chat, rf.photo.fileId, { caption })
      else await ctx.api.sendMessage(chat, caption)
    }
  } catch {
    /* sharing is best effort */
  }
}
async function projectKeyboard(prefix = 'payproj'): Promise<InlineKeyboard> {
  const { data } = await admin()
    .from('projects')
    .select('id, name')
    .eq('status', 'active')
    .order('name')
    .limit(20)
  const kb = new InlineKeyboard()
  for (const p of data ?? []) kb.text(p.name.slice(0, 40), `${prefix}:${p.id}`).row()
  kb.text('⏭ Skip (not project related)', `${prefix}:skip`)
  return kb
}

async function submitRequest(bot: Bot<BotContext>, ctx: BotContext) {
  const profile = ctx.profile!
  const pay = ctx.session.pay
  if (!pay?.amount || !pay.purpose) {
    await ctx.reply('Something went wrong with the request. Start again with /pay.')
    ctx.session.pay = undefined
    return
  }

  try {
    const pr = await createPaymentRequest({
      requesterId: profile.id,
      amount: pay.amount,
      purpose: pay.purpose,
      projectId: pay.projectId ?? null,
      isProjectRelated: !!pay.projectId,
      sourceChannel: 'telegram',
    })

    // Attach a photo / document if one was sent with this message.
    const fileId = ctx.message?.photo?.at(-1)?.file_id ?? ctx.message?.document?.file_id
    if (fileId) {
      const fileName = ctx.message?.document?.file_name ?? `telegram-${Date.now()}.jpg`
      try {
        const path = await uploadTelegramFile(bot, fileId, fileName, pr.id, profile.id)
        await attachDocument({ requestId: pr.id, kind: 'proforma', url: path, fileName, uploadedBy: profile.id })
      } catch {
        await ctx.reply('Request created, but I could not save the attachment.')
      }
    }

    ctx.session.pay = undefined
    await ctx.reply(
      `✅ Request ${pr.reference} submitted for ${formatETB(pr.amount, pr.currency)}.\n` +
      `It has been routed to the ${pr.current_approver_role ?? 'finance'} approver.` +
      (pr.requires_check ? '\n⚠️ Over 30,000 ETB — settlement will require a check (BPV).' : '')
    )
  } catch (e) {
    ctx.session.pay = undefined
    await ctx.reply(`Could not create the request: ${e instanceof Error ? e.message : 'unknown error'}`)
  }
}

async function handleApprovalCallback(ctx: BotContext, action: PaymentAction, requestId: string) {
  if (action === 'reject' || action === 'clarify') {
    // Ask for a short reason, then act on the next text message.
    ctx.session.awaitingReason = {
      action,
      requestId,
      messageId: ctx.callbackQuery!.message?.message_id ?? 0,
      chatId: ctx.chat?.id ?? 0,
    }
    await ctx.answerCallbackQuery()
    await ctx.reply(action === 'reject'
      ? 'Send a short reason for rejecting this request.'
      : 'Send what clarification you need.')
    return
  }

  if (action === 'approve') {
    await runApproverAction(ctx, 'approve', requestId)
    return
  }

  await ctx.answerCallbackQuery()
}

/** Payer tapped 💵 Mark paid on a "Ready to pay" message. */
async function startSettle(ctx: BotContext, requestId: string) {
  const profile = ctx.profile!
  if (!FINANCE_ROLES.includes(profile.role)) {
    await ctx.answerCallbackQuery('Only finance or admin can mark a payment as paid.')
    return
  }
  const db = admin()
  const { data: pr } = await db
    .from('payment_requests')
    .select('id, reference, status, approved_by, requires_check, bpv_number, wht_amount, wht_receipt_number, payment_method, amount, currency, net_payable')
    .eq('id', requestId)
    .maybeSingle()
  if (!pr) { await ctx.answerCallbackQuery('Request not found.'); return }
  if (!['approved', 'processing'].includes(pr.status)) {
    await ctx.answerCallbackQuery(`${pr.reference} is ${pr.status}, not waiting for payment.`)
    return
  }
  if (pr.approved_by === profile.id) {
    await ctx.answerCallbackQuery({ text: 'You approved this request, so someone else must pay it (segregation of duties).', show_alert: true })
    return
  }
  const { count } = await db
    .from('payment_documents')
    .select('id', { count: 'exact', head: true })
    .eq('payment_request_id', pr.id)
    .in('kind', ['bank_screenshot', 'bank_advice', 'bpv', 'receipt', 'invoice'])

  ctx.session.pay = undefined
  ctx.session.awaitingReason = undefined
  ctx.session.awaitingReply = undefined
  ctx.session.receipt = undefined
  ctx.session.settle = {
    requestId: pr.id,
    reference: pr.reference,
    step: 'proof',
    hasProof: (count ?? 0) > 0,
    needsBpv: pr.requires_check && !pr.bpv_number,
    needsWht: Number(pr.wht_amount) > 0 && !pr.wht_receipt_number,
    hadMethod: !!pr.payment_method,
    chatId: ctx.chat?.id ?? 0,
    messageId: ctx.callbackQuery?.message?.message_id ?? 0,
  }
  await ctx.answerCallbackQuery()
  const net = Number(pr.net_payable ?? pr.amount)
  await ctx.reply(
    `Paying ${pr.reference}: ${formatETB(net, pr.currency)} to the supplier.\n\n` +
    `Send the bank transfer screenshot (photo or PDF).` +
    ((count ?? 0) > 0 ? ' A proof is already attached, so you can /skip this.' : '') +
    `\n/cancel to stop.`
  )
}

/** Ask for the next missing item, or settle when everything is in. */
async function settleNext(ctx: BotContext) {
  const st = ctx.session.settle!
  if (st.step === 'proof') {
    st.step = 'ftref'
    await ctx.reply('Type the bank transfer reference (e.g. FT24123ABC45), or /skip if there is none (cheque, cash).')
    return
  }
  if (st.step === 'ftref' && st.needsBpv) {
    st.step = 'bpv'
    await ctx.reply('Type the BPV / cheque number (required over 30,000 ETB).')
    return
  }
  if ((st.step === 'ftref' || st.step === 'bpv') && st.needsWht) {
    st.step = 'wht'
    await ctx.reply('Type the withholding receipt number you issued to the supplier.')
    return
  }

  const profile = ctx.profile!
  const result = await performAction({
    requestId: st.requestId,
    actorId: profile.id,
    actorRole: profile.role,
    action: 'pay',
    transactionRef: st.transactionRef ?? null,
    bpvNumber: st.bpv ?? null,
    whtReceiptNumber: st.wht ?? null,
    paymentMethod: st.transactionRef && !st.hadMethod ? 'bank_transfer' : null,
    bankAccountId: st.bankAccountId ?? null,
  })

  // Several bank accounts and none chosen yet: ask which one, then settle.
  if (!result.ok && result.error === BANK_REQUIRED && !st.bankAccountId) {
    const { data: banks } = await admin().from('bank_accounts').select('id, name')
      .eq('is_active', true).neq('kind', 'cash').order('name')
    st.step = 'bank'
    await ctx.reply('Paid from which account?', {
      reply_markup: { inline_keyboard: (banks ?? []).map((b) => [{ text: b.name, callback_data: `paybank:${b.id}` }]) },
    })
    return
  }
  ctx.session.settle = undefined

  if (!result.ok) {
    await ctx.reply(`Not marked paid: ${result.error ?? 'unknown error'}\nTap 💵 Mark paid again to retry (the screenshot is kept).`)
    return
  }
  const pr = result.request as PaymentRequest
  const done = `${outcomeLine(pr, 'pay', profile.name)}${pr.transaction_ref ? `\nRef: ${pr.transaction_ref}` : ''}`
  try {
    if (st.chatId && st.messageId) await ctx.api.editMessageText(st.chatId, st.messageId, done)
  } catch {
    /* message too old to edit */
  }
  await ctx.reply(
    `✅ ${pr.reference} marked paid.` +
    (pr.category === 'purchase' ? ' The proof of payment is being sent to the requester and the company group.' : '')
  )
}

/** Requester tapped 💬 Reply on a clarification message. */
async function startReply(ctx: BotContext, requestId: string) {
  const profile = ctx.profile!
  const { data: pr } = await admin()
    .from('payment_requests')
    .select('id, reference, status, requester_id')
    .eq('id', requestId)
    .maybeSingle()
  if (!pr || pr.requester_id !== profile.id) {
    await ctx.answerCallbackQuery('Only the requester can answer this.')
    return
  }
  if (pr.status !== 'clarification') {
    await ctx.answerCallbackQuery(`${pr.reference} is no longer waiting for an answer.`)
    return
  }
  ctx.session.pay = undefined
  ctx.session.awaitingReason = undefined
  ctx.session.settle = undefined
  ctx.session.receipt = undefined
  ctx.session.awaitingReply = { requestId: pr.id, reference: pr.reference, attached: 0 }
  await ctx.answerCallbackQuery()
  await ctx.reply(
    `Send your answer for ${pr.reference} as a text message.\n` +
    `You can send a photo or file first (a caption counts as the answer). /cancel to stop.`
  )
}

/** Send the requester's answer: the request goes back to the approvers. */
async function sendReply(ctx: BotContext, answer: string) {
  const ar = ctx.session.awaitingReply!
  const result = await performAction({
    requestId: ar.requestId,
    actorId: ctx.profile!.id,
    actorRole: ctx.profile!.role,
    action: 'reply',
    reason: answer,
  })
  ctx.session.awaitingReply = undefined
  if (!result.ok) {
    await ctx.reply(result.error ?? 'Could not send your answer.')
    return
  }
  await ctx.reply(
    `✅ Answer sent for ${ar.reference}` +
    (ar.attached ? ` with ${ar.attached} file${ar.attached > 1 ? 's' : ''}` : '') +
    `. It is back with the approvers.`
  )
}

async function runApproverAction(
  ctx: BotContext,
  action: PaymentAction,
  requestId: string,
  reason?: string,
  origin?: AwaitingReason
) {
  const profile = ctx.profile!
  const result = await performAction({
    requestId,
    actorId: profile.id,
    actorRole: profile.role,
    action,
    reason: reason ?? null,
  })

  if (!result.ok) {
    if (ctx.callbackQuery) await ctx.answerCallbackQuery(result.error?.slice(0, 190) ?? 'Action failed')
    else await ctx.reply(result.error ?? 'Action failed')
    return
  }

  const pr = result.request as PaymentRequest
  const summary = outcomeLine(pr, action, profile.name)

  // Edit the original approval message (if we can find it) to show the outcome.
  try {
    if (ctx.callbackQuery?.message) {
      await ctx.editMessageText(summary)
    } else if (origin?.chatId && origin.messageId) {
      await ctx.api.editMessageText(origin.chatId, origin.messageId, summary)
    }
  } catch {
    /* message may be too old to edit */
  }

  if (ctx.callbackQuery) await ctx.answerCallbackQuery('Done')
  else await ctx.reply(summary)
}

function outcomeLine(pr: PaymentRequest, action: PaymentAction, actorName: string): string {
  const base = `${pr.reference} — ${formatETB(pr.amount, pr.currency)}\n${pr.purpose}`
  const verb: Record<PaymentAction, string> = {
    approve: `✅ Approved by ${actorName}`,
    reject: `❌ Rejected by ${actorName}${pr.rejected_reason ? ` — ${pr.rejected_reason}` : ''}`,
    clarify: `❓ Clarification requested by ${actorName}`,
    pay: `💵 Paid by ${actorName}`,
    post: `📘 Posted by ${actorName}`,
    cancel: `🚫 Cancelled`,
    reply: `💬 Answered by ${actorName}`,
  }
  return `${base}\n\n${verb[action]}`
}
