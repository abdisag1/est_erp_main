/**
 * Bank & cash balances per account per month (migration 0011).
 *
 * For each account and month:
 *   opening   = last month's statement balance when it was entered, otherwise
 *               the account's opening balance + everything recorded since
 *               tracking started
 *   in        = collections received into the account
 *   out       = payments made from the account (cash that left: after withholding)
 *   expected  = opening + in − out
 *   difference = the statement's ending balance − expected
 * A difference is money that moved without being recorded in the ERP (bank
 * charges, withholding/VAT paid to the tax office, transfers between accounts,
 * a missing expense...).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { addisDate, monthPeriod, periodBounds } from '@/lib/finance-reports'

export interface BankAccount {
  id: string
  name: string
  bank: string
  account_number: string | null
  kind: 'bank' | 'cash'
  opening_balance: number
  /** First day of the month tracking starts (balance at the start of that day) */
  opening_date: string | null
  is_active: boolean
}

export interface Closing {
  bank_account_id: string
  year: number
  month: number
  statement_balance: number
  statement_out: number | null
  statement_in: number | null
  note: string | null
}

export interface OutRow {
  id: string
  date: string
  reference: string | null
  purpose: string
  payee: string | null
  method: string | null
  bank_account_id: string | null
  amount: number
}
export interface InRow {
  id: string
  date: string
  reference: string | null
  customer: string | null
  method: string
  bank_account_id: string | null
  amount: number
}

export interface AccountMonth {
  account: BankAccount
  /** Month is before tracking started for this account */
  notStarted: boolean
  opening: number | null
  openingSource: 'statement' | 'computed' | null
  recordedIn: number
  recordedOut: number
  expectedClosing: number | null
  closing: Closing | null
  /** statement balance − expected closing */
  difference: number | null
  /** statement money out − recorded out (positive: more left the bank than recorded) */
  outDifference: number | null
  inDifference: number | null
}

export interface BankMonth {
  year: number
  month: number
  accounts: AccountMonth[]
  out: OutRow[]
  in: InRow[]
  /** Paid in the month without an account */
  unassignedOut: number
  unassignedIn: number
  totalOut: number
  totalIn: number
}

export interface BankRaw {
  accounts: BankAccount[]
  closings: Closing[]
  /** Every paid request from the earliest opening date (or the month) to the end of the month */
  out: OutRow[]
  in: InRow[]
}

const round = (n: number) => Math.round(n * 100) / 100
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`
function prevMonth(y: number, m: number) { return m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 } }

/** Pure: everything for one month from the raw rows. */
export function summariseBankMonth(year: number, month: number, raw: BankRaw): BankMonth {
  const { from, to } = monthPeriod(year, month)
  const inMonth = (d: string) => d >= from && d <= to
  const before = (d: string) => d < from
  const prev = prevMonth(year, month)

  const accounts = raw.accounts.map((account): AccountMonth => {
    const mine = <T extends { bank_account_id: string | null }>(rows: T[]) => rows.filter((r) => r.bank_account_id === account.id)
    const outs = mine(raw.out)
    const ins = mine(raw.in)
    const recordedOut = round(outs.filter((r) => inMonth(r.date)).reduce((s, r) => s + r.amount, 0))
    const recordedIn = round(ins.filter((r) => inMonth(r.date)).reduce((s, r) => s + r.amount, 0))
    const closing = raw.closings.find((c) => c.bank_account_id === account.id && c.year === year && c.month === month) ?? null
    const prevClosing = raw.closings.find((c) => c.bank_account_id === account.id && c.year === prev.y && c.month === prev.m)

    const start = account.opening_date
    const notStarted = !!start && start > to
    let opening: number | null = null
    let openingSource: AccountMonth['openingSource'] = null
    if (!notStarted && start && start.slice(0, 7) === ym(year, month)) {
      opening = Number(account.opening_balance); openingSource = 'computed'
    } else if (!notStarted && prevClosing) {
      opening = Number(prevClosing.statement_balance); openingSource = 'statement'
    } else if (!notStarted && start) {
      const since = (d: string) => d >= start && before(d)
      opening = round(Number(account.opening_balance)
        + ins.filter((r) => since(r.date)).reduce((s, r) => s + r.amount, 0)
        - outs.filter((r) => since(r.date)).reduce((s, r) => s + r.amount, 0))
      openingSource = 'computed'
    }
    const expectedClosing = opening == null ? null : round(opening + recordedIn - recordedOut)
    return {
      account, notStarted, opening, openingSource, recordedIn, recordedOut, expectedClosing, closing,
      difference: closing && expectedClosing != null ? round(Number(closing.statement_balance) - expectedClosing) : null,
      outDifference: closing?.statement_out != null ? round(Number(closing.statement_out) - recordedOut) : null,
      inDifference: closing?.statement_in != null ? round(Number(closing.statement_in) - recordedIn) : null,
    }
  })

  const known = new Set(raw.accounts.map((a) => a.id))
  const out = raw.out.filter((r) => inMonth(r.date)).sort((a, b) => a.date.localeCompare(b.date) || (a.reference ?? '').localeCompare(b.reference ?? ''))
  const ins = raw.in.filter((r) => inMonth(r.date)).sort((a, b) => a.date.localeCompare(b.date))
  const sum = (rows: { amount: number }[]) => round(rows.reduce((s, r) => s + r.amount, 0))
  return {
    year, month, accounts, out, in: ins,
    unassignedOut: sum(out.filter((r) => !r.bank_account_id || !known.has(r.bank_account_id))),
    unassignedIn: sum(ins.filter((r) => !r.bank_account_id || !known.has(r.bank_account_id))),
    totalOut: sum(out),
    totalIn: sum(ins),
  }
}

export const MIGRATION_MISSING = 'Bank balances are not set up yet: run migration 0011_bank_balances.sql in Supabase.'

/** Load the rows for one month and summarise them. */
export async function buildBankMonth(
  admin: SupabaseClient, year: number, month: number,
): Promise<{ ok: true; data: BankMonth } | { ok: false; error: string }> {
  const { data: accounts, error: aErr } = await admin
    .from('bank_accounts')
    .select('id, name, bank, account_number, kind, opening_balance, opening_date, is_active')
    .order('name')
  if (aErr) return { ok: false, error: aErr.message.includes('kind') || aErr.message.includes('opening') ? MIGRATION_MISSING : aErr.message }

  const period = monthPeriod(year, month)
  const openings = (accounts ?? []).map((a) => a.opening_date).filter(Boolean) as string[]
  const earliest = openings.length ? openings.reduce((a, b) => (a < b ? a : b)) : period.from
  const from = earliest < period.from ? earliest : period.from
  const { startIso } = periodBounds({ from, to: period.to })
  const { endIso } = periodBounds(period)
  const prev = prevMonth(year, month)

  const [pays, cols, closings] = await Promise.all([
    admin.from('payment_requests')
      .select('id, reference, purpose, amount, net_payable, payment_method, bank_account_id, paid_at, vendor:vendors(name), requester:profiles!payment_requests_requester_id_fkey(name)')
      .in('status', ['paid', 'posted'])
      .gte('paid_at', startIso).lt('paid_at', endIso)
      .limit(5000),
    admin.from('collections')
      .select('id, reference, amount, method, bank_account_id, received_date, customer:customers(name)')
      .eq('status', 'active')
      .gte('received_date', from).lte('received_date', period.to)
      .limit(5000),
    admin.from('bank_month_closings')
      .select('bank_account_id, year, month, statement_balance, statement_out, statement_in, note')
      .or(`and(year.eq.${year},month.eq.${month}),and(year.eq.${prev.y},month.eq.${prev.m})`),
  ])
  const err = pays.error ?? cols.error ?? closings.error
  if (err) return { ok: false, error: err.message.includes('bank_account_id') || err.message.includes('bank_month_closings') ? MIGRATION_MISSING : err.message }

  type Named = { name: string } | { name: string }[] | null
  const nameOf = (v: Named) => (Array.isArray(v) ? v[0]?.name : v?.name) ?? null
  const raw: BankRaw = {
    accounts: (accounts ?? []).map((a) => ({ ...a, opening_balance: Number(a.opening_balance) })) as BankAccount[],
    closings: (closings.data ?? []).map((c) => ({
      ...c,
      statement_balance: Number(c.statement_balance),
      statement_out: c.statement_out == null ? null : Number(c.statement_out),
      statement_in: c.statement_in == null ? null : Number(c.statement_in),
    })) as Closing[],
    out: (pays.data ?? []).map((p) => ({
      id: p.id,
      date: addisDate(p.paid_at as string),
      reference: p.reference,
      purpose: p.purpose,
      payee: nameOf(p.vendor as Named) ?? nameOf(p.requester as Named),
      method: p.payment_method,
      bank_account_id: p.bank_account_id,
      amount: Number(p.net_payable ?? p.amount),
    })),
    in: (cols.data ?? []).map((c) => ({
      id: c.id,
      date: c.received_date as string,
      reference: c.reference,
      customer: nameOf(c.customer as Named),
      method: c.method,
      bank_account_id: c.bank_account_id,
      amount: Number(c.amount),
    })),
  }
  return { ok: true, data: summariseBankMonth(year, month, raw) }
}
