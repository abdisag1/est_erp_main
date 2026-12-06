/**
 * Month-end close: VAT is filed monthly, so every expense has to be complete
 * before the month ends. The countdown starts on the 1st; on reminder days a
 * daily job tells each person what they still have open (in-app + Telegram).
 *
 * Open items, and who has to act:
 *   receipt_missing        paid/posted payment without a supplier receipt
 *                          or accepted declaration          → the requester
 *   declaration_to_approve declaration waiting for the lead  → project lead,
 *                          else the declarer's line manager, else finance
 *   declaration_to_accept  lead-approved declaration         → finance
 *   payment_to_post        paid, receipt complete, not yet posted → finance
 *
 * Dates follow Addis Ababa time (UTC+3).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyInApp, formatETB } from '@/lib/finance-actions'
import { sendStatusUpdateTelegram } from '@/lib/telegram/notify'

const ADDIS_OFFSET_MS = 3 * 60 * 60 * 1000
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December']
/** Reminders go out on these days of the month, plus each of the last LAST_DAYS days. */
export const REMINDER_DAYS = [1, 10, 20]
export const LAST_DAYS = 5
const FINANCE_ACTORS = ['finance', 'finance_manager']

export type OpenItemKind = 'receipt_missing' | 'declaration_to_approve' | 'declaration_to_accept' | 'payment_to_post'

export interface OpenItem {
  kind: OpenItemKind
  id: string                 // payment request or declaration id
  reference: string
  amount: number
  label: string              // payee / purpose
  date: string               // YYYY-MM-DD (date paid)
  overdue: boolean           // belongs to a month that has already closed
  assignees: string[]        // profile ids who should act
}

export const OPEN_ITEM_LABELS: Record<OpenItemKind, { one: string; many: string; action: string }> = {
  receipt_missing: { one: 'paid payment without a receipt', many: 'paid payments without a receipt', action: 'Add the supplier receipt, or declare it if there is none' },
  declaration_to_approve: { one: 'declaration to approve', many: 'declarations to approve', action: 'Approve or reject as project lead' },
  declaration_to_accept: { one: 'declaration to accept', many: 'declarations to accept', action: 'Accept or reject for finance' },
  payment_to_post: { one: 'paid payment to post', many: 'paid payments to post', action: 'Post to the books' },
}

// ── Calendar ─────────────────────────────────────────────────────────────────────
export interface MonthClock {
  today: string        // YYYY-MM-DD in Addis Ababa
  day: number
  year: number
  month: number        // 1–12
  monthName: string
  lastDay: number
  closesOn: string     // YYYY-MM-DD
  daysLeft: number     // 0 on the last day
  isReminderDay: boolean
}

export function monthClock(now: Date = new Date()): MonthClock {
  const d = new Date(now.getTime() + ADDIS_OFFSET_MS)
  const year = d.getUTCFullYear()
  const month = d.getUTCMonth() + 1
  const day = d.getUTCDate()
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const daysLeft = lastDay - day
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    today: `${year}-${pad(month)}-${pad(day)}`,
    day, year, month,
    monthName: MONTHS[month - 1],
    lastDay,
    closesOn: `${year}-${pad(month)}-${pad(lastDay)}`,
    daysLeft,
    isReminderDay: REMINDER_DAYS.includes(day) || daysLeft < LAST_DAYS,
  }
}

export function countdownText(c: MonthClock): string {
  if (c.daysLeft === 0) return `${c.monthName} closes today`
  if (c.daysLeft === 1) return `${c.monthName} closes tomorrow`
  return `${c.monthName} closes in ${c.daysLeft} days`
}

function addisDate(iso: string): string {
  return new Date(new Date(iso).getTime() + ADDIS_OFFSET_MS).toISOString().slice(0, 10)
}

// ── Open items ───────────────────────────────────────────────────────────────────
interface PrRow {
  id: string; reference: string | null; amount: number; purpose: string | null; status: string
  receipt_status: string; paid_at: string; requester_id: string; vendor: { name: string } | null
}
interface DcRow {
  id: string; reference: string | null; amount: number; payee_name: string; status: string
  payment_date: string; declared_by: string; lead_approved_by: string | null
  project: { lead_id: string | null } | null
  declarer: { line_manager_id: string | null } | null
}

export async function loadOpenItems(admin: SupabaseClient, clock: MonthClock = monthClock()): Promise<OpenItem[]> {
  const monthStart = `${clock.year}-${String(clock.month).padStart(2, '0')}-01`
  const [prs, dcs, profiles] = await Promise.all([
    admin.from('payment_requests')
      .select('id, reference, amount, purpose, status, receipt_status, paid_at, requester_id, vendor:vendors(name)')
      .in('status', ['paid', 'posted']),
    admin.from('payment_declarations')
      .select(`id, reference, amount, payee_name, status, payment_date, declared_by, lead_approved_by,
        project:projects(lead_id), declarer:profiles!payment_declarations_declared_by_fkey(line_manager_id)`)
      .in('status', ['submitted', 'lead_approved']),
    admin.from('profiles').select('id, role').eq('status', 'active'),
  ])
  if (prs.error) throw new Error(prs.error.message)
  if (dcs.error) throw new Error(dcs.error.message)
  const activeProfiles = (profiles.data ?? []) as { id: string; role: string }[]
  const activeIds = new Set(activeProfiles.map((p) => p.id))
  const financeIds = activeProfiles.filter((p) => FINANCE_ACTORS.includes(p.role)).map((p) => p.id)

  const items: OpenItem[] = []
  for (const pr of (prs.data ?? []) as unknown as PrRow[]) {
    const date = addisDate(pr.paid_at)
    const base = {
      id: pr.id,
      reference: pr.reference ?? '—',
      amount: Number(pr.amount),
      label: pr.vendor?.name || pr.purpose || '',
      date,
      overdue: date < monthStart,
    }
    if (['pending', 'declared_rejected'].includes(pr.receipt_status)) {
      items.push({ ...base, kind: 'receipt_missing', assignees: [pr.requester_id] })
    }
    // Ready to post once the receipt side is complete.
    if (pr.status === 'paid' && ['matched', 'declared'].includes(pr.receipt_status)) {
      items.push({ ...base, kind: 'payment_to_post', assignees: financeIds })
    }
  }

  for (const dc of (dcs.data ?? []) as unknown as DcRow[]) {
    const base = {
      id: dc.id,
      reference: dc.reference ?? '—',
      amount: Number(dc.amount),
      label: dc.payee_name,
      date: dc.payment_date,
      overdue: dc.payment_date < monthStart,
    }
    if (dc.status === 'submitted') {
      const lead = dc.project?.lead_id ?? dc.declarer?.line_manager_id ?? null
      // A lead or manager who has left (inactive) cannot act: finance picks it up.
      const assignees = lead && lead !== dc.declared_by && activeIds.has(lead)
        ? [lead]
        : financeIds.filter((id) => id !== dc.declared_by)
      items.push({ ...base, kind: 'declaration_to_approve', assignees })
    } else {
      // The declarer and the lead approver cannot accept their own.
      const assignees = financeIds.filter((id) => id !== dc.declared_by && id !== dc.lead_approved_by)
      items.push({ ...base, kind: 'declaration_to_accept', assignees })
    }
  }

  items.sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference))
  return items
}

export function itemsFor(items: OpenItem[], userId: string): OpenItem[] {
  return items.filter((i) => i.assignees.includes(userId))
}

// ── Reminder text ────────────────────────────────────────────────────────────────
export function reminderText(clock: MonthClock, mine: OpenItem[], appUrl?: string | null): { title: string; message: string } {
  const overdue = mine.filter((i) => i.overdue).length
  const title = overdue
    ? `${countdownText(clock)} · ${overdue} item${overdue === 1 ? '' : 's'} from an earlier month still open`
    : `${countdownText(clock)} · finish your open items`

  const kinds = Object.keys(OPEN_ITEM_LABELS) as OpenItemKind[]
  const lines: string[] = []
  for (const kind of kinds) {
    const list = mine.filter((i) => i.kind === kind)
    if (!list.length) continue
    const l = OPEN_ITEM_LABELS[kind]
    const refs = list.slice(0, 5).map((i) => `${i.reference}${i.overdue ? ' (late)' : ''}`).join(', ')
    const more = list.length > 5 ? ` and ${list.length - 5} more` : ''
    lines.push(`${list.length} ${list.length === 1 ? l.one : l.many}: ${refs}${more}. ${l.action}.`)
  }
  const total = mine.reduce((s, i) => s + i.amount, 0)
  lines.push(`Complete these by ${clock.closesOn} so they count in the ${clock.monthName} VAT return (${formatETB(total)} open).`)
  if (appUrl) lines.push(`${appUrl.replace(/\/$/, '')}/dashboard/finance`)
  return { title, message: lines.join('\n') }
}

// ── Daily job ────────────────────────────────────────────────────────────────────
export interface ReminderRun {
  sent: boolean
  reason?: string
  clock: MonthClock
  recipients: number
  items: number
}

/**
 * Send reminders if today is a reminder day and they have not gone out yet.
 * `force` (admin "send now") skips both checks and does not mark the day.
 */
export async function runMonthEndReminders(admin: SupabaseClient, opts: { force?: boolean; now?: Date } = {}): Promise<ReminderRun> {
  const clock = monthClock(opts.now)
  if (!opts.force && !clock.isReminderDay) {
    return { sent: false, reason: 'Not a reminder day', clock, recipients: 0, items: 0 }
  }
  if (!opts.force) {
    // Claim the day first, so a retried or overlapping cron never sends twice.
    const { error } = await admin.from('month_end_reminder_runs').insert({ run_date: clock.today })
    if (error) {
      if (error.code === '23505') return { sent: false, reason: 'Already sent today', clock, recipients: 0, items: 0 }
      throw new Error(error.message)
    }
  }

  const items = await loadOpenItems(admin, clock)
  const recipients = [...new Set(items.flatMap((i) => i.assignees))]
  const { data: people } = await admin.from('profiles')
    .select('id, status, telegram_user_id').in('id', recipients.length ? recipients : ['00000000-0000-0000-0000-000000000000'])
  const active = new Map(((people ?? []) as { id: string; status: string; telegram_user_id: number | null }[])
    .filter((p) => p.status === 'active').map((p) => [p.id, p]))
  const appUrl = process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_APP_URL || null

  let sentTo = 0
  for (const userId of recipients) {
    const person = active.get(userId)
    if (!person) continue
    const mine = itemsFor(items, userId)
    if (!mine.length) continue
    const { title, message } = reminderText(clock, mine, appUrl)
    await notifyInApp(admin, [userId], title, message)
    if (person.telegram_user_id) await sendStatusUpdateTelegram(person.telegram_user_id, `⏰ ${title}\n\n${message}`)
    sentTo++
  }

  if (!opts.force) {
    await admin.from('month_end_reminder_runs')
      .update({ recipients: sentTo, items: items.length }).eq('run_date', clock.today)
  }
  return { sent: true, clock, recipients: sentTo, items: items.length }
}
