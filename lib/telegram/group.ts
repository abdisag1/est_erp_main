/**
 * Pure helpers for the bot's group mode (no grammY / Supabase imports, so they
 * are easy to test). The bot code in lib/telegram/bot.ts uses them.
 */
import type { DocumentKind, PaymentStatus } from '@/types/finance'

export const FINANCE_ROLES = ['finance', 'finance_manager', 'admin']
/** Roles allowed to link or unlink a group. */
export const GROUP_ADMIN_ROLES = ['finance_manager', 'admin']

export type ChatType = 'private' | 'group' | 'supergroup' | 'channel'

export function isGroupChat(type: ChatType | undefined): boolean {
  return type === 'group' || type === 'supergroup'
}

/** Payment request references in a caption, e.g. "PR-2026-000014", upper-cased and de-duplicated. */
export function findReferences(text: string | undefined | null): string[] {
  if (!text) return []
  const found = text.match(/\bPR-\d{4}-\d{6}\b/gi) ?? []
  return [...new Set(found.map((r) => r.toUpperCase()))]
}

/** Commands this bot answers. Others (e.g. meant for another bot) are ignored in groups. */
export const BOT_COMMANDS = ['start', 'link', 'pay', 'declare', 'status', 'cancel', 'skip', 'linkgroup', 'unlinkgroup']

/**
 * The command a message is for this bot, e.g. "/pay" or "/pay@EverSparkERPBot"
 * → "pay". Null for plain text, unknown commands, or commands addressed to
 * another bot.
 */
export function ownCommand(text: string | undefined | null, botUsername: string): string | null {
  const m = text?.match(/^\/([a-z0-9_]+)(?:@(\w+))?(?:\s|$)/i)
  if (!m) return null
  const [, name, target] = m
  if (target && target.toLowerCase() !== botUsername.toLowerCase()) return null
  return BOT_COMMANDS.includes(name.toLowerCase()) ? name.toLowerCase() : null
}

/**
 * What kind of document a caption describes. Keywords win; otherwise finance
 * posting on an approved/paid request means a bank transfer screenshot, and
 * anyone else means the supplier receipt.
 */
export function guessDocKind(
  caption: string,
  opts: { isFinance: boolean; status: PaymentStatus }
): DocumentKind {
  const c = caption.toLowerCase()
  if (/\b(withholding|wht)\b/.test(c)) return 'withholding_receipt'
  if (/\b(bank|transfer|screenshot|ft\d*)\b/.test(c)) return 'bank_screenshot'
  if (/\bbpv\b/.test(c)) return 'bpv'
  if (/\bproforma\b/.test(c)) return 'proforma'
  if (/\binvoice\b/.test(c)) return 'invoice'
  if (/\breceipt\b/.test(c)) return 'receipt'
  if (/\bcontract\b/.test(c)) return 'contract'
  if (/\bgrn\b|goods received/.test(c)) return 'grn'
  if (opts.isFinance && ['approved', 'processing', 'paid', 'posted'].includes(opts.status)) return 'bank_screenshot'
  if (['submitted', 'clarification', 'draft'].includes(opts.status)) return 'proforma'
  return 'receipt'
}

/** Who may attach a file to a request from Telegram (mirrors who can see it in the ERP). */
export function canAttachTo(
  profile: { id: string; role: string },
  pr: { requester_id: string; status: PaymentStatus; project_lead_id?: string | null }
): { ok: true } | { ok: false; reason: string } {
  if (['rejected', 'cancelled'].includes(pr.status)) {
    return { ok: false, reason: `this request is ${pr.status}` }
  }
  const allowed = profile.id === pr.requester_id
    || FINANCE_ROLES.includes(profile.role)
    || (!!pr.project_lead_id && profile.id === pr.project_lead_id)
  return allowed ? { ok: true } : { ok: false, reason: 'only the requester, the project lead or finance can add files to it' }
}

/** Short notice for the group when a payment is paid. No amounts: the group is wider than finance. */
export function paidGroupNotice(pr: {
  reference: string | null
  purpose: string
  requester?: { name?: string | null } | null
  receipt_status?: string | null
}): string {
  const who = pr.requester?.name ?? 'The requester'
  const lines = [`💵 ${pr.reference} has been paid — ${pr.purpose}`]
  if (!pr.receipt_status || ['pending', 'declared_rejected'].includes(pr.receipt_status)) {
    lines.push(``, `${who}, please post the supplier receipt here with ${pr.reference} in the caption.`)
  }
  return lines.join('\n')
}
