/** Payroll types and the pure payslip calculation (migration 0012). */

export interface TaxBracket { upto: number | null; rate: number; deduct: number }

export interface PayrollSettings {
  employee_pension_rate: number
  employer_pension_rate: number
  tax_brackets: TaxBracket[]
  days_basis: number
  /** Company practice: the 11% employer share is also deducted from the employee's pay (migration 0013) */
  deduct_employer_pension: boolean
}

// ── The law the payroll follows ─────────────────────────────────────────────
/** Income Tax (Amendment) Proclamation No. 1395/2017 (Federal Negarit Gazette No. 64, 1 Sept 2025). */
export const TAX_LAW = {
  short: 'Proc. 1395/2017',
  name: 'Income Tax (Amendment) Proclamation No. 1395/2017',
  rates: 'Art. 11 (employment income tax rates)',
  cashLimit: 'Art. 81 (method of payment)',
  /** Applies to employment income derived from 8 July 2025 (Hamle 1, 2017 E.C.). */
  effective: '2025-07-08',
  /** Payments over this must go by cheque, bank transfer or an NBE-authorised payment system (Art. 81). */
  cashLimitAmount: 50_000,
} as const

/** Monthly employment income tax rates, Art. 11 of Proc. 1395/2017. */
export const PROCLAMATION_BRACKETS: TaxBracket[] = [
  { upto: 2000, rate: 0, deduct: 0 },
  { upto: 4000, rate: 0.15, deduct: 300 },
  { upto: 7000, rate: 0.2, deduct: 500 },
  { upto: 10000, rate: 0.25, deduct: 850 },
  { upto: 14000, rate: 0.3, deduct: 1350 },
  { upto: null, rate: 0.35, deduct: 2050 },
]

/** True when the brackets in use are the Art. 11 rates (same bands, rates and deductions). */
export function bracketsMatchProclamation(b: TaxBracket[]): boolean {
  const key = (x: TaxBracket[]) => JSON.stringify([...x]
    .sort((p, q) => (p.upto ?? Infinity) - (q.upto ?? Infinity))
    .map((t) => [t.upto ?? null, Number(t.rate), Number(t.deduct)]))
  return key(b) === key(PROCLAMATION_BRACKETS)
}

/** "2,001 – 4,000 at 15%" for the band an amount falls in. */
export function taxBand(taxable: number, brackets: TaxBracket[]): { label: string; rate: number; deduct: number } {
  const sorted = [...brackets].sort((a, b) => (a.upto ?? Infinity) - (b.upto ?? Infinity))
  const i = Math.max(0, sorted.findIndex((b) => b.upto == null || taxable <= b.upto))
  const band = sorted[i]
  const from = i === 0 ? 0 : (sorted[i - 1].upto ?? 0) + 1
  const n = (v: number) => v.toLocaleString('en-US')
  const label = band.upto == null ? `over ${n(from - 1)}` : `${n(from)} – ${n(band.upto)}`
  return { label: `${label} at ${Math.round(band.rate * 100)}%`, rate: band.rate, deduct: band.deduct }
}

/** What an amount you enter on the payroll is, under the proclamation. */
export const FIELD_NOTES: Record<string, string> = {
  days_worked: 'Days employed in the month. Basic salary is paid for these days ÷ 30.',
  non_taxable_allowance: 'Transport allowance: exempt from employment income tax only up to the limit set by the income tax regulation. Put any part above the limit in "House & other".',
  taxable_allowance: `House, position and other allowances: employment income, taxed with the salary at the ${TAX_LAW.short} ${TAX_LAW.rates.split(' (')[0]} rates.`,
  overtime: `Overtime is employment income: added to the taxed salary for the month it is paid (${TAX_LAW.short} ${TAX_LAW.rates.split(' (')[0]}).`,
  other_taxable: `Bonus, commission or any other pay for the month: employment income, taxed with the salary (${TAX_LAW.short} ${TAX_LAW.rates.split(' (')[0]}).`,
  advance_deduction: 'Salary advance recovered this month. It is not taxed again and does not change the income tax; it only lowers net pay.',
  other_deduction: 'Other deductions agreed with the employee (loans, penalties, etc.). They do not lower the taxed salary.',
}

/** 0.07 → 7 (no floating-point tail). */
export const pct = (rate: number) => Math.round(Number(rate) * 10000) / 100

const fmt2 = (n: number) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * The comments for one employee's payroll line: how each amount was worked
 * out and which rule of the proclamation it follows.
 */
export function payslipNotes(l: PayrollInputs & PayrollResult, s: PayrollSettings): string[] {
  const notes: string[] = []
  const art = `${TAX_LAW.short} ${TAX_LAW.rates.split(' (')[0]}`
  if (Number(l.days_worked) < s.days_basis) {
    notes.push(`Basic salary ${fmt2(l.basic_salary)} × ${l.days_worked}/${s.days_basis} days = ${fmt2(l.basic_earned)}.`)
  }
  const parts = [['basic', l.basic_earned], ['house & other', l.taxable_allowance], ['overtime', l.overtime], ['other taxable', l.other_taxable]]
    .filter(([, v]) => Number(v) > 0) as [string, number][]
  notes.push(`Taxed salary ${fmt2(l.taxable_income)} = ${parts.map(([k, v]) => `${k} ${fmt2(v)}`).join(' + ') || '0'}`
    + (Number(l.non_taxable_allowance) > 0 ? `; transport ${fmt2(l.non_taxable_allowance)} is left out as tax-free.` : '.'))
  if (Number(l.taxable_income) <= 0) {
    notes.push(`Income tax 0: nothing taxable (${art}).`)
  } else {
    const b = taxBand(Number(l.taxable_income), s.tax_brackets)
    notes.push(b.rate === 0
      ? `Income tax 0: ${fmt2(l.taxable_income)} is in the ${b.label} band (${art}).`
      : `Income tax ${fmt2(l.income_tax)} = ${fmt2(l.taxable_income)} × ${Math.round(b.rate * 100)}% − ${fmt2(b.deduct)} (band ${b.label}, ${art}).`)
  }
  if (l.pension_applies) {
    notes.push(`Pension ${pct(s.employee_pension_rate)}% = ${fmt2(l.pension_employee)} and ${pct(s.employer_pension_rate)}% = ${fmt2(l.pension_employer)}, on the basic salary earned only (allowances excluded).`
      + (s.deduct_employer_pension ? ` Both are deducted from pay (company practice; by the pension law the ${pct(s.employer_pension_rate)}% is a company cost).` : ` The ${pct(s.employer_pension_rate)}% is paid by the company.`))
  } else {
    notes.push('No pension: not covered by the pension scheme.')
  }
  if (Number(l.advance_deduction) + Number(l.other_deduction) > 0) {
    notes.push(`Advance and other deductions ${fmt2(Number(l.advance_deduction) + Number(l.other_deduction))} come off net pay only; the income tax is unchanged.`)
  }
  if (Number(l.net_pay) > TAX_LAW.cashLimitAmount) {
    notes.push(`Net pay is over ${fmt2(TAX_LAW.cashLimitAmount)}: it must be paid by bank transfer or cheque, not cash (${TAX_LAW.short} ${TAX_LAW.cashLimit.split(' (')[0]}).`)
  }
  return notes
}

export const DEFAULT_PAYROLL_SETTINGS: PayrollSettings = {
  employee_pension_rate: 0.07,
  employer_pension_rate: 0.11,
  days_basis: 30,
  deduct_employer_pension: true,
  tax_brackets: PROCLAMATION_BRACKETS,
}

export interface Employee {
  id: string
  full_name: string
  profile_id: string | null
  position: string | null
  tin: string | null
  pension_number: string | null
  bank_name: string | null
  bank_account: string | null
  basic_salary: number
  taxable_allowance: number
  non_taxable_allowance: number
  pension_applies: boolean
  start_date: string | null
  end_date: string | null
  is_active: boolean
  notes: string | null
}

export type PayrollStatus = 'draft' | 'finalized' | 'void'

export interface PayrollRun {
  id: string
  year: number
  month: number
  status: PayrollStatus
  total_gross: number
  total_tax: number
  total_pension_employee: number
  total_pension_employer: number
  total_deductions: number
  total_net: number
  net_request_id: string | null
  tax_request_id: string | null
  pension_request_id: string | null
  notes: string | null
  finalized_at: string | null
  void_reason: string | null
  created_at: string
}

/** The month's inputs for one employee. */
export interface PayrollInputs {
  basic_salary: number
  days_worked: number
  taxable_allowance: number
  non_taxable_allowance: number
  overtime: number
  other_taxable: number
  advance_deduction: number
  other_deduction: number
  pension_applies: boolean
}

export interface PayrollResult {
  basic_earned: number
  gross: number
  taxable_income: number
  income_tax: number
  pension_employee: number
  pension_employer: number
  net_pay: number
}

export interface PayrollLine extends PayrollInputs, PayrollResult {
  id: string
  run_id: string
  employee_id: string
  full_name: string
  position: string | null
  tin: string | null
  pension_number: string | null
  bank_name: string | null
  bank_account: string | null
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** Monthly employment income tax on a taxable income. */
export function incomeTax(taxable: number, brackets: TaxBracket[]): number {
  if (!(taxable > 0)) return 0
  const sorted = [...brackets].sort((a, b) => (a.upto ?? Infinity) - (b.upto ?? Infinity))
  const band = sorted.find((b) => b.upto == null || taxable <= b.upto) ?? sorted[sorted.length - 1]
  return Math.max(0, r2(taxable * band.rate - band.deduct))
}

/**
 * One payslip. Pension is on the (prorated) basic salary; income tax on
 * everything taxable (basic earned + taxable allowance + overtime + other),
 * not on the employee's pension contribution's base reduction (Ethiopian
 * practice: pension is not deducted before tax).
 */
export function computePayslip(i: PayrollInputs, s: PayrollSettings): PayrollResult {
  const days = Math.min(Math.max(Number(i.days_worked) || 0, 0), s.days_basis)
  const basic_earned = r2(Number(i.basic_salary) * days / s.days_basis)
  const taxable_income = r2(basic_earned + Number(i.taxable_allowance) + Number(i.overtime) + Number(i.other_taxable))
  const gross = r2(taxable_income + Number(i.non_taxable_allowance))
  const income_tax = incomeTax(taxable_income, s.tax_brackets)
  const pension_employee = i.pension_applies ? r2(basic_earned * s.employee_pension_rate) : 0
  const pension_employer = i.pension_applies ? r2(basic_earned * s.employer_pension_rate) : 0
  const pensionOut = pension_employee + (s.deduct_employer_pension ? pension_employer : 0)
  const net_pay = r2(gross - income_tax - pensionOut - Number(i.advance_deduction) - Number(i.other_deduction))
  return { basic_earned, gross, taxable_income, income_tax, pension_employee, pension_employer, net_pay }
}

export interface PayrollTotals {
  total_gross: number
  total_tax: number
  total_pension_employee: number
  total_pension_employer: number
  total_deductions: number
  total_net: number
}

export function payrollTotals(lines: (PayrollResult & { advance_deduction: number; other_deduction: number })[]): PayrollTotals {
  const sum = (f: (l: (typeof lines)[number]) => number) => r2(lines.reduce((s, l) => s + Number(f(l)), 0))
  return {
    total_gross: sum((l) => l.gross),
    total_tax: sum((l) => l.income_tax),
    total_pension_employee: sum((l) => l.pension_employee),
    total_pension_employer: sum((l) => l.pension_employer),
    total_deductions: sum((l) => Number(l.advance_deduction) + Number(l.other_deduction)),
    total_net: sum((l) => l.net_pay),
  }
}

// ── Ethiopian calendar (payroll months are Ethiopian: Meskerem … Nehase) ────
export const ETH_MONTHS = ['Meskerem', 'Tikimt', 'Hidar', 'Tahsas', 'Tir', 'Yekatit', 'Megabit', 'Miyazia', 'Ginbot', 'Sene', 'Hamle', 'Nehase', 'Pagume']
const ETH_EPOCH = 1723856
const UNIX_EPOCH_JDN = 2440588

/** Ethiopian date → Gregorian 'YYYY-MM-DD'. */
export function ethToGreg(y: number, m: number, d: number): string {
  const jdn = ETH_EPOCH + 365 + 365 * (y - 1) + Math.floor(y / 4) + 30 * m + d - 31
  return new Date((jdn - UNIX_EPOCH_JDN) * 86_400_000).toISOString().slice(0, 10)
}

/** Gregorian 'YYYY-MM-DD' → Ethiopian date. */
export function gregToEth(iso: string): { year: number; month: number; day: number } {
  const jdn = Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000) + UNIX_EPOCH_JDN
  const r = (jdn - ETH_EPOCH) % 1461
  const n = (r % 365) + 365 * Math.floor(r / 1460)
  const year = 4 * Math.floor((jdn - ETH_EPOCH) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460)
  return { year, month: Math.floor(n / 30) + 1, day: (n % 30) + 1 }
}

/** Gregorian first and last day of an Ethiopian month (30 days; Pagume 5 or 6). */
export function ethMonthPeriod(year: number, month: number): { from: string; to: string } {
  const last = month < 13 ? 30 : (year % 4 === 3 ? 6 : 5)
  return { from: ethToGreg(year, month, 1), to: ethToGreg(year, month, last) }
}

/** "Hidar 2019 E.C." */
export const runLabel = (r: { year: number; month: number }) => `${ETH_MONTHS[r.month - 1]} ${r.year} E.C.`
/** "Hidar 1/2019 – Hidar 30/2019 E.C." */
export const runPeriodLabel = (r: { year: number; month: number }) =>
  `${ETH_MONTHS[r.month - 1]} 1/${r.year} – ${ETH_MONTHS[r.month - 1]} 30/${r.year} E.C.`

/** Trip details stored on per diem / accommodation requests. */
export interface TripDetails {
  traveller: string
  destination: string
  from: string
  to: string
  days: number
  nights: number
  per_diem_rate?: number | null
  accommodation_rate?: number | null
}

/** Days (inclusive) and nights between two dates. */
export function tripLength(from: string, to: string): { days: number; nights: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return null
  const a = Date.parse(`${from}T00:00:00Z`), b = Date.parse(`${to}T00:00:00Z`)
  if (!(b >= a)) return null
  const nights = Math.round((b - a) / 86_400_000)
  return { days: nights + 1, nights }
}
