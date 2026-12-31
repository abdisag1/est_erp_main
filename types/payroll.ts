/** Payroll types and the pure payslip calculation (migration 0012). */

export interface TaxBracket { upto: number | null; rate: number; deduct: number }

export interface PayrollSettings {
  employee_pension_rate: number
  employer_pension_rate: number
  tax_brackets: TaxBracket[]
  days_basis: number
}

export const DEFAULT_PAYROLL_SETTINGS: PayrollSettings = {
  employee_pension_rate: 0.07,
  employer_pension_rate: 0.11,
  days_basis: 30,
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
  const net_pay = r2(gross - income_tax - pension_employee - Number(i.advance_deduction) - Number(i.other_deduction))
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

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const runLabel = (r: { year: number; month: number }) => `${MONTH_NAMES[r.month - 1]} ${r.year}`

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
