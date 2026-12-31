/**
 * Payroll (migration 0012): employees, monthly runs, finalising into payment
 * requests. Finance, the finance manager and the GM; writes use the service
 * role after the caller's role was checked by the route.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { financeAdminClient, createPaymentRequest, logEvent } from '@/lib/finance-actions'
import {
  computePayslip, payrollTotals, runLabel, ethMonthPeriod, DEFAULT_PAYROLL_SETTINGS, TAX_LAW, bracketsMatchProclamation,
  type PayrollSettings, type PayrollLine, type PayrollRun, type Employee, type TaxBracket,
} from '@/types/payroll'

type Result<T> = { ok: true; data: T } | { ok: false; status: number; error: string }
const fail = (status: number, error: string) => ({ ok: false as const, status, error })
const ok = <T,>(data: T) => ({ ok: true as const, data })
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

export const MIGRATION_MISSING = 'Payroll is not set up yet: run migration 0012_payroll_per_diem.sql in Supabase.'
const isMissing = (m: string) => /payroll|employees|schema cache|does not exist/.test(m) && /relation|table|schema cache|column/.test(m)
const dbFail = (e: { message: string }) => fail(400, isMissing(e.message) ? MIGRATION_MISSING : e.message)

/** A money value ≥ 0, rounded to cents; `undefined` when absent, 'bad' when invalid. */
function amount(v: unknown): number | undefined | 'bad' {
  if (v === undefined) return undefined
  if (v === null || v === '') return 0
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[, ]/g, ''))
  if (!Number.isFinite(n) || n < 0 || n > 1e10) return 'bad'
  return Math.round(n * 100) / 100
}

export async function loadPayrollSettings(db: SupabaseClient): Promise<PayrollSettings> {
  // select('*') so it still works before migration 0013 adds deduct_employer_pension.
  const { data } = await db.from('payroll_settings').select('*').maybeSingle()
  if (!data) return DEFAULT_PAYROLL_SETTINGS
  return {
    deduct_employer_pension: data.deduct_employer_pension ?? DEFAULT_PAYROLL_SETTINGS.deduct_employer_pension,
    employee_pension_rate: Number(data.employee_pension_rate),
    employer_pension_rate: Number(data.employer_pension_rate),
    days_basis: Number(data.days_basis),
    tax_brackets: (data.tax_brackets as TaxBracket[]).map((b) => ({ upto: b.upto == null ? null : Number(b.upto), rate: Number(b.rate), deduct: Number(b.deduct) })),
  }
}

// ── Employees ───────────────────────────────────────────────────────────────
export async function saveEmployee(body: Record<string, unknown>, userId: string, id?: string): Promise<Result<Employee>> {
  const patch: Record<string, unknown> = {}
  if (!id || 'full_name' in body) {
    const name = text(body.full_name)
    if (!name) return fail(400, 'Enter the employee’s full name.')
    patch.full_name = name
  }
  for (const k of ['position', 'tin', 'pension_number', 'bank_name', 'bank_account', 'notes'] as const) {
    if (k in body) patch[k] = text(body[k])
  }
  for (const k of ['basic_salary', 'taxable_allowance', 'non_taxable_allowance'] as const) {
    const a = amount(body[k])
    if (a === 'bad') return fail(400, `${k.replace(/_/g, ' ')} must be a positive number.`)
    if (a !== undefined) patch[k] = a
  }
  for (const k of ['start_date', 'end_date'] as const) {
    if (k in body) {
      const d = text(body[k])
      if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return fail(400, 'Dates must look like 2026-12-31.')
      patch[k] = d
    }
  }
  if ('profile_id' in body) patch.profile_id = text(body.profile_id)
  if ('pension_applies' in body) patch.pension_applies = !!body.pension_applies
  if ('is_active' in body) patch.is_active = !!body.is_active
  if (!id) patch.created_by = userId

  const db = financeAdminClient()
  const q = id
    ? db.from('employees').update(patch).eq('id', id).select('*').single()
    : db.from('employees').insert(patch).select('*').single()
  const { data, error } = await q
  if (error) {
    if (error.code === '23505') return fail(409, 'That ERP user is already linked to another employee.')
    return dbFail(error)
  }
  return ok(data as Employee)
}

// ── Runs ────────────────────────────────────────────────────────────────────
/** Days an employee was employed in the (Ethiopian) month, capped at the basis. */
export function daysEmployed(e: Pick<Employee, 'start_date' | 'end_date'>, year: number, month: number, basis: number): number {
  const { from, to } = ethMonthPeriod(year, month)
  const start = e.start_date && e.start_date > from ? e.start_date : from
  const end = e.end_date && e.end_date < to ? e.end_date : to
  if (end < start) return 0
  if (start === from && end === to) return basis
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1
  return Math.min(days, basis)
}

function lineFor(e: Employee, year: number, month: number, s: PayrollSettings) {
  const inputs = {
    basic_salary: Number(e.basic_salary),
    days_worked: daysEmployed(e, year, month, s.days_basis),
    taxable_allowance: Number(e.taxable_allowance),
    non_taxable_allowance: Number(e.non_taxable_allowance),
    overtime: 0, other_taxable: 0, advance_deduction: 0, other_deduction: 0,
    pension_applies: e.pension_applies,
  }
  return {
    employee_id: e.id, full_name: e.full_name, position: e.position, tin: e.tin, pension_number: e.pension_number,
    bank_name: e.bank_name, bank_account: e.bank_account,
    ...inputs, ...computePayslip(inputs, s),
  }
}

async function employeesFor(db: SupabaseClient, year: number, month: number) {
  const { from, to } = ethMonthPeriod(year, month)
  const { data, error } = await db.from('employees').select('*').eq('is_active', true).order('full_name')
  if (error) return { error }
  const list = (data as Employee[]).filter((e) => (!e.start_date || e.start_date <= to) && (!e.end_date || e.end_date >= from))
  return { list }
}

async function refreshTotals(db: SupabaseClient, runId: string) {
  const { data } = await db.from('payroll_lines').select('gross, income_tax, pension_employee, pension_employer, net_pay, advance_deduction, other_deduction').eq('run_id', runId)
  const totals = payrollTotals((data ?? []).map((l) => ({
    basic_earned: 0, taxable_income: 0,
    gross: Number(l.gross), income_tax: Number(l.income_tax), pension_employee: Number(l.pension_employee),
    pension_employer: Number(l.pension_employer), net_pay: Number(l.net_pay),
    advance_deduction: Number(l.advance_deduction), other_deduction: Number(l.other_deduction),
  })))
  await db.from('payroll_runs').update(totals).eq('id', runId)
  return totals
}

export async function createRun(body: Record<string, unknown>, userId: string): Promise<Result<PayrollRun>> {
  const year = Number(body.year), month = Number(body.month)
  // Ethiopian year and month (Meskerem = 1 … Nehase = 12)
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || year < 2000 || year > 2100) return fail(400, 'Choose the Ethiopian month.')
  const db = financeAdminClient()
  const s = await loadPayrollSettings(db)
  const emp = await employeesFor(db, year, month)
  if (emp.error) return dbFail(emp.error)
  if (!emp.list.length) return fail(400, 'Add the employees first: there is nobody to pay for that month.')

  const { data: run, error } = await db.from('payroll_runs').insert({ year, month, created_by: userId }).select('*').single()
  if (error) {
    if (error.code === '23505') return fail(409, `There is already a payroll for ${runLabel({ year, month })}.`)
    return dbFail(error)
  }
  const lines = emp.list.map((e) => ({ run_id: run.id, ...lineFor(e, year, month, s) }))
  const { error: lErr } = await db.from('payroll_lines').insert(lines)
  if (lErr) { await db.from('payroll_runs').delete().eq('id', run.id); return dbFail(lErr) }
  await refreshTotals(db, run.id)
  const { data } = await db.from('payroll_runs').select('*').eq('id', run.id).single()
  return ok(data as PayrollRun)
}

/** Add active employees that are missing from a draft run. */
export async function addMissingEmployees(runId: string): Promise<Result<{ added: number }>> {
  const db = financeAdminClient()
  const { data: run } = await db.from('payroll_runs').select('*').eq('id', runId).maybeSingle()
  if (!run) return fail(404, 'Payroll not found.')
  if (run.status !== 'draft') return fail(400, 'Only a draft payroll can change.')
  const s = await loadPayrollSettings(db)
  const emp = await employeesFor(db, run.year, run.month)
  if (emp.error) return dbFail(emp.error)
  const { data: existing } = await db.from('payroll_lines').select('employee_id').eq('run_id', runId)
  const have = new Set((existing ?? []).map((l) => l.employee_id))
  const add = emp.list.filter((e) => !have.has(e.id)).map((e) => ({ run_id: runId, ...lineFor(e, run.year, run.month, s) }))
  if (add.length) {
    const { error } = await db.from('payroll_lines').insert(add)
    if (error) return dbFail(error)
    await refreshTotals(db, runId)
  }
  return ok({ added: add.length })
}

const INPUT_FIELDS = ['taxable_allowance', 'non_taxable_allowance', 'overtime', 'other_taxable', 'advance_deduction', 'other_deduction'] as const

export async function updateLine(lineId: string, body: Record<string, unknown>): Promise<Result<PayrollLine>> {
  const db = financeAdminClient()
  const { data: line } = await db.from('payroll_lines').select('*').eq('id', lineId).maybeSingle()
  if (!line) return fail(404, 'Line not found.')
  const s = await loadPayrollSettings(db)
  const next: Record<string, unknown> = {}
  for (const k of INPUT_FIELDS) {
    const a = amount(body[k])
    if (a === 'bad') return fail(400, `${k.replace(/_/g, ' ')} must be a positive number.`)
    if (a !== undefined) next[k] = a
  }
  if ('days_worked' in body) {
    const d = Number(body.days_worked)
    if (!Number.isFinite(d) || d < 0 || d > s.days_basis) return fail(400, `Days worked must be between 0 and ${s.days_basis}.`)
    next.days_worked = d
  }
  if ('pension_applies' in body) next.pension_applies = !!body.pension_applies
  const merged = { ...line, ...next }
  const result = computePayslip({
    basic_salary: Number(merged.basic_salary), days_worked: Number(merged.days_worked),
    taxable_allowance: Number(merged.taxable_allowance), non_taxable_allowance: Number(merged.non_taxable_allowance),
    overtime: Number(merged.overtime), other_taxable: Number(merged.other_taxable),
    advance_deduction: Number(merged.advance_deduction), other_deduction: Number(merged.other_deduction),
    pension_applies: !!merged.pension_applies,
  }, s)
  const { data, error } = await db.from('payroll_lines').update({ ...next, ...result }).eq('id', lineId).select('*').single()
  if (error) return dbFail(error)
  await refreshTotals(db, line.run_id)
  return ok(data as PayrollLine)
}

export async function removeLine(lineId: string): Promise<Result<null>> {
  const db = financeAdminClient()
  const { data: line } = await db.from('payroll_lines').select('run_id').eq('id', lineId).maybeSingle()
  if (!line) return fail(404, 'Line not found.')
  const { error } = await db.from('payroll_lines').delete().eq('id', lineId)
  if (error) return dbFail(error)
  await refreshTotals(db, line.run_id)
  return ok(null)
}

/**
 * Freeze the run and raise its payment requests: net salaries, income tax
 * (to the tax office) and pension (employee + employer, to the pension agency).
 */
export async function finalizeRun(runId: string, userId: string): Promise<Result<PayrollRun>> {
  const db = financeAdminClient()
  const { data: run } = await db.from('payroll_runs').select('*').eq('id', runId).maybeSingle()
  if (!run) return fail(404, 'Payroll not found.')
  if (run.status !== 'draft') return fail(400, `This payroll is already ${run.status}.`)
  const { data: lines } = await db.from('payroll_lines').select('*').eq('run_id', runId)
  if (!lines?.length) return fail(400, 'The payroll has no employees.')
  const negative = lines.filter((l) => Number(l.net_pay) < 0)
  if (negative.length) return fail(400, `Net pay is below zero for ${negative.map((l) => l.full_name).join(', ')}: reduce the deductions.`)
  // Income tax must follow the proclamation's Art. 11 rates, and every line
  // must have been worked out with them.
  const settings = await loadPayrollSettings(db)
  if (!bracketsMatchProclamation(settings.tax_brackets)) {
    return fail(400, `The income tax brackets in the payroll settings are not the ${TAX_LAW.short} ${TAX_LAW.rates} rates. Fix them before finalising.`)
  }
  const stale = lines.filter((l) => computePayslip(l as PayrollLine, settings).income_tax !== Number(l.income_tax))
  if (stale.length) {
    return fail(400, `Income tax for ${stale.map((l) => l.full_name).join(', ')} was worked out with other rates: change and re-save any amount on the line to recalculate it.`)
  }
  const missingBank = lines.filter((l) => Number(l.net_pay) > 0 && !l.bank_account)
  const t = await refreshTotals(db, runId)
  const label = runLabel(run)
  const n = lines.length

  const made: string[] = []
  try {
    const raise = async (amt: number, purpose: string, coa: string, details: Record<string, unknown>) => {
      if (!(amt > 0)) return null
      const pr = await createPaymentRequest({
        requesterId: userId, amount: amt, purpose, coaCode: coa, category: 'payroll',
        paymentMethod: 'bank_transfer', sourceChannel: 'web', payrollRunId: runId, details,
      })
      made.push(pr.id)
      return pr.id
    }
    const net = await raise(t.total_net, `Payroll ${label} – net salaries (${n} employee${n === 1 ? '' : 's'}); pay by bank transfer (${TAX_LAW.short} ${TAX_LAW.cashLimit})`, '600001001',
      { payroll: label, part: 'net', employees: n, missing_bank_account: missingBank.map((l) => l.full_name) })
    const tax = await raise(t.total_tax, `Payroll ${label} – employment income tax withheld at the ${TAX_LAW.short} ${TAX_LAW.rates.split(' (')[0]} rates (pay to the tax office by the end of the next month)`, '600001001',
      { payroll: label, part: 'income_tax', law: `${TAX_LAW.name}, ${TAX_LAW.rates}` })
    const pension = await raise(r2(t.total_pension_employee + t.total_pension_employer),
      `Payroll ${label} – pension: ${fmt(t.total_pension_employee)} (7%) + ${fmt(t.total_pension_employer)} (11%) (pay to the pension agency)`,
      '600002001', { payroll: label, part: 'pension', employee: t.total_pension_employee, employer: t.total_pension_employer })
    const { data, error } = await db.from('payroll_runs').update({
      status: 'finalized', finalized_by: userId, finalized_at: new Date().toISOString(),
      net_request_id: net, tax_request_id: tax, pension_request_id: pension,
    }).eq('id', runId).eq('status', 'draft').select('*').single()
    if (error || !data) throw new Error(error?.message ?? 'The payroll changed while finalising; try again.')
    return ok(data as PayrollRun)
  } catch (e) {
    if (made.length) await db.from('payment_requests').update({ status: 'cancelled' }).in('id', made)
    return fail(400, e instanceof Error ? e.message : 'Could not finalise the payroll.')
  }
}

const PAID = ['paid', 'posted']

/** Void a draft, or a finalised run whose payments are not paid yet (they are cancelled). */
export async function voidRun(runId: string, reason: string | null, userId: string): Promise<Result<null>> {
  const db = financeAdminClient()
  const { data: run } = await db.from('payroll_runs').select('*').eq('id', runId).maybeSingle()
  if (!run) return fail(404, 'Payroll not found.')
  if (run.status === 'void') return fail(400, 'Already void.')
  const ids = [run.net_request_id, run.tax_request_id, run.pension_request_id].filter(Boolean) as string[]
  if (ids.length) {
    const { data: prs } = await db.from('payment_requests').select('id, reference, status').in('id', ids)
    const paid = (prs ?? []).filter((p) => PAID.includes(p.status))
    if (paid.length) return fail(400, `Already paid: ${paid.map((p) => p.reference).join(', ')}. A paid payroll cannot be voided.`)
    for (const p of prs ?? []) {
      if (p.status === 'cancelled') continue
      await db.from('payment_requests').update({ status: 'cancelled' }).eq('id', p.id)
      await logEvent(db, p.id, userId, 'cancel', p.status, 'cancelled', `Payroll ${runLabel(run)} voided${reason ? `: ${reason}` : ''}`)
    }
  }
  const { error } = await db.from('payroll_runs').update({ status: 'void', void_reason: text(reason) }).eq('id', runId)
  if (error) return dbFail(error)
  return ok(null)
}

const r2 = (x: number) => Math.round(x * 100) / 100
const fmt = (x: number) => `ETB ${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
