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

export const DEFAULT_PAYROLL_SETTINGS: PayrollSettings = {
  employee_pension_rate: 0.07,
  employer_pension_rate: 0.11,
  days_basis: 30,
  deduct_employer_pension: true,
  tax_brackets: [
    { upto: 2000, rate: 0, deduct: 0 },
    { upto: 4000, rate: 0.15, deduct: 300 },
    { upto: 7000, rate: 0.2, deduct: 500 },
    { upto: 10000, rate: 0.25, deduct: 850 },
    { upto: 14000, rate: 0.3, deduct: 1350 },
    { upto: null, rate: 0.35, deduct: 2050 },
  ],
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
