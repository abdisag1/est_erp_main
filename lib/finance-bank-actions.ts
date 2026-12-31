/** Writes for the Bank & cash page (finance, finance manager, GM). */
import { financeAdminClient } from '@/lib/finance-actions'
import { MIGRATION_MISSING } from '@/lib/finance-bank'

type Result<T> = { ok: true; data: T } | { ok: false; status: number; error: string }
const fail = (status: number, error: string) => ({ ok: false as const, status, error })
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** A money value: a number ≥ 0 (or any sign when `signed`), rounded to cents; null when blank. */
export function money(v: unknown, signed = false): number | null | 'bad' {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[, ]/g, ''))
  if (!Number.isFinite(n) || (!signed && n < 0) || Math.abs(n) > 1e12) return 'bad'
  return Math.round(n * 100) / 100
}

function dbFail(e: { code?: string; message: string }) {
  if (e.code === '23505') return fail(409, 'An account with that name already exists.')
  if (/column|relation|schema cache/.test(e.message) && /kind|opening|bank_month_closings|bank_account_id/.test(e.message)) return fail(400, MIGRATION_MISSING)
  return fail(400, e.message)
}

export async function saveBankAccount(body: Record<string, unknown>, id?: string): Promise<Result<unknown>> {
  const patch: Record<string, unknown> = {}
  if (!id || 'name' in body) {
    const name = text(body.name)
    if (!name) return fail(400, 'Give the account a name, e.g. "CBE – main".')
    patch.name = name
  }
  if (!id || 'bank' in body) patch.bank = text(body.bank) ?? (body.kind === 'cash' ? 'Cash' : null)
  if (!id && !patch.bank) return fail(400, 'Which bank is it with?')
  if ('account_number' in body) patch.account_number = text(body.account_number)
  if ('kind' in body) {
    if (!['bank', 'cash'].includes(String(body.kind))) return fail(400, 'Kind is bank or cash.')
    patch.kind = body.kind
  }
  if ('opening_balance' in body) {
    const m = money(body.opening_balance, true)
    if (m === 'bad') return fail(400, 'Opening balance must be a number.')
    patch.opening_balance = m ?? 0
  }
  if ('opening_month' in body) {
    const om = text(body.opening_month)
    if (om && !/^\d{4}-(0[1-9]|1[0-2])$/.test(om)) return fail(400, 'Opening month must look like 2026-12.')
    patch.opening_date = om ? `${om}-01` : null
  }
  if ('is_active' in body) patch.is_active = !!body.is_active

  const db = financeAdminClient()
  const q = id
    ? db.from('bank_accounts').update(patch).eq('id', id).select('*').single()
    : db.from('bank_accounts').insert(patch).select('*').single()
  const { data, error } = await q
  if (error) return dbFail(error)
  return { ok: true, data }
}

export async function saveClosing(body: Record<string, unknown>, userId: string): Promise<Result<unknown>> {
  const accountId = text(body.bank_account_id)
  const year = Number(body.year), month = Number(body.month)
  if (!accountId || !Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return fail(400, 'Account, year and month are required.')
  }
  const db = financeAdminClient()
  const balance = money(body.statement_balance, true)
  if (balance === 'bad') return fail(400, 'Ending balance must be a number.')
  if (balance === null) {
    const { error } = await db.from('bank_month_closings').delete().match({ bank_account_id: accountId, year, month })
    return error ? dbFail(error) : { ok: true, data: null }
  }
  const out = money(body.statement_out), inn = money(body.statement_in)
  if (out === 'bad' || inn === 'bad') return fail(400, 'Statement totals must be positive numbers.')
  const { data, error } = await db.from('bank_month_closings').upsert({
    bank_account_id: accountId, year, month,
    statement_balance: balance, statement_out: out, statement_in: inn,
    note: text(body.note), recorded_by: userId, recorded_at: new Date().toISOString(),
  }).select('*').single()
  if (error) return dbFail(error)
  return { ok: true, data }
}

/** Set (or clear) the account a paid request or a collection went through. */
export async function assignAccount(body: Record<string, unknown>): Promise<Result<unknown>> {
  const accountId = text(body.bank_account_id)
  const kind = body.kind === 'collection' ? 'collection' : 'payment'
  const id = text(body.id)
  if (!id) return fail(400, 'Which payment?')
  const db = financeAdminClient()
  if (accountId) {
    const { data: acct } = await db.from('bank_accounts').select('id').eq('id', accountId).eq('is_active', true).maybeSingle()
    if (!acct) return fail(400, 'That account is not active.')
  }
  const q = kind === 'payment'
    ? db.from('payment_requests').update({ bank_account_id: accountId }).eq('id', id).in('status', ['paid', 'posted']).select('id')
    : db.from('collections').update({ bank_account_id: accountId }).eq('id', id).eq('status', 'active').select('id')
  const { data, error } = await q
  if (error) return dbFail(error)
  if (!data?.length) return fail(404, kind === 'payment' ? 'Only paid requests can be assigned to an account.' : 'Collection not found.')
  return { ok: true, data: { id, bank_account_id: accountId } }
}
