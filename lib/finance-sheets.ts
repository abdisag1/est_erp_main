/**
 * Expense register in Google Sheets.
 *
 * One spreadsheet per year ("Expense Register 2026") in the Finance shared
 * drive, folder 02 – Budgeting & Reporting:
 *   - "Projects" tab: budget vs spend per project (same figures as Project costs)
 *   - "01 Jan" … "12 Dec" tabs: every paid / posted payment request and every
 *     accepted declaration made without a payment request, by date paid.
 *
 * The ERP is the source of truth. Each sync rewrites a whole tab from the
 * database, so it is safe to repeat and anything typed into the sheet is
 * overwritten. Months follow Addis Ababa time (UTC+3).
 */
import { after } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createGoogleFile, findFile, isDriveConfigured } from '@/lib/google/drive'
import {
  a1, batchUpdate, clearRange, listSheets, safeText, SheetsError, writeValues,
  type SheetProps, type SheetRequest,
} from '@/lib/google/sheets'
import {
  DECLARATION_REASON_LABELS, PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS, RECEIPT_STATUS_LABELS,
  type DeclarationReason, type PaymentMethod, type PaymentStatus, type ReceiptStatus,
} from '@/types/finance'

const SPREADSHEET_MIME = 'application/vnd.google-apps.spreadsheet'
const PROJECTS_TAB = 'Projects'
const ADDIS_OFFSET_MS = 3 * 60 * 60 * 1000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export interface YearMonth { year: number; month: number } // month 1–12

// ── Dates (Addis Ababa, UTC+3, no daylight saving) ──────────────────────────────
export function addisYearMonth(input: string | Date = new Date()): YearMonth {
  // A bare date (YYYY-MM-DD) is already a local calendar date.
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    return { year: Number(input.slice(0, 4)), month: Number(input.slice(5, 7)) }
  }
  const d = new Date(new Date(input).getTime() + ADDIS_OFFSET_MS)
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 }
}

function addisDate(iso: string): string {
  return new Date(new Date(iso).getTime() + ADDIS_OFFSET_MS).toISOString().slice(0, 10)
}

function addisNow(): string {
  return new Date(Date.now() + ADDIS_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ')
}

function monthBounds({ year, month }: YearMonth) {
  const start = Date.UTC(year, month - 1, 1) - ADDIS_OFFSET_MS
  const end = Date.UTC(year, month, 1) - ADDIS_OFFSET_MS
  const firstDay = `${year}-${String(month).padStart(2, '0')}-01`
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 }
  const nextFirstDay = `${next.y}-${String(next.m).padStart(2, '0')}-01`
  return { startIso: new Date(start).toISOString(), endIso: new Date(end).toISOString(), firstDay, nextFirstDay }
}

export function monthTabTitle(month: number): string {
  return `${String(month).padStart(2, '0')} ${MONTHS[month - 1]}`
}

function monthOfTab(title: string): number | null {
  const m = title.match(/^(\d{2}) [A-Z][a-z]{2}$/)
  return m ? Number(m[1]) : null
}

// ── Spreadsheet per year ───────────────────────────────────────────────────────
interface Register { year: number; spreadsheetId: string; url: string; sheets: SheetProps[] }

async function registerFolder(admin: SupabaseClient): Promise<string> {
  const { data } = await admin.from('drive_folders').select('kind, folder_id')
    .in('kind', ['budgeting_reporting', 'financial_management'])
  const byKind = new Map((data ?? []).map((r) => [r.kind as string, r.folder_id as string]))
  const folder = byKind.get('budgeting_reporting') ?? byKind.get('financial_management')
  if (!folder) throw new Error('No Drive folder configured for "budgeting_reporting"')
  return folder
}

/** Find this year's spreadsheet, or create it in the Finance drive. */
async function ensureRegister(admin: SupabaseClient, year: number): Promise<Register> {
  const { data: row } = await admin.from('expense_registers')
    .select('spreadsheet_id, url').eq('year', year).maybeSingle()

  if (row?.spreadsheet_id) {
    try {
      return { year, spreadsheetId: row.spreadsheet_id, url: row.url, sheets: await listSheets(row.spreadsheet_id) }
    } catch (e) {
      // Deleted or moved out of reach: forget it and make a new one.
      if (!(e instanceof SheetsError) || e.status !== 404) throw e
      await admin.from('expense_registers').delete().eq('year', year)
    }
  }

  const folder = await registerFolder(admin)
  const name = `Expense Register ${year}`
  const file = (await findFile(folder, name, SPREADSHEET_MIME)) ?? (await createGoogleFile(folder, name, SPREADSHEET_MIME))
  const url = file.webViewLink ?? `https://docs.google.com/spreadsheets/d/${file.id}/edit`
  await admin.from('expense_registers').upsert({ year, spreadsheet_id: file.id, url, last_error: null })
  return { year, spreadsheetId: file.id, url, sheets: await listSheets(file.id) }
}

const HEADER_FORMAT = {
  userEnteredFormat: {
    textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } },
    backgroundColor: { red: 0.12, green: 0.25, blue: 0.5 },
    wrapStrategy: 'WRAP',
    verticalAlignment: 'MIDDLE',
  },
}

/** Make sure a tab exists (with a frozen, styled header row). Returns its sheetId. */
async function ensureTab(reg: Register, title: string, index: number): Promise<number> {
  const existing = reg.sheets.find((s) => s.title === title)
  if (existing) return existing.sheetId

  // A brand-new spreadsheet has one empty "Sheet1": reuse it for the Projects tab.
  const blank = title === PROJECTS_TAB
    ? reg.sheets.find((s) => s.title === 'Sheet1' || s.title === 'Sheet 1')
    : undefined

  let sheetId: number
  try {
    if (blank) {
      await batchUpdate(reg.spreadsheetId, [{
        updateSheetProperties: { properties: { sheetId: blank.sheetId, title, index: 0 }, fields: 'title,index' },
      }])
      sheetId = blank.sheetId
    } else {
      const res = await batchUpdate(reg.spreadsheetId, [{
        addSheet: { properties: { title, index: Math.min(index, reg.sheets.length) } },
      }])
      const added = res.replies?.[0] as { addSheet?: { properties: SheetProps } } | undefined
      sheetId = added!.addSheet!.properties.sheetId
    }
  } catch (e) {
    // Another sync created it a moment ago.
    if (!(e instanceof Error) || !/already exists/i.test(e.message)) throw e
    reg.sheets = await listSheets(reg.spreadsheetId)
    const found = reg.sheets.find((s) => s.title === title)
    if (!found) throw e
    return found.sheetId
  }

  await batchUpdate(reg.spreadsheetId, [
    {
      updateSheetProperties: {
        properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
        fields: 'gridProperties.frozenRowCount',
      },
    },
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: HEADER_FORMAT,
        fields: 'userEnteredFormat(textFormat,backgroundColor,wrapStrategy,verticalAlignment)',
      },
    },
  ])
  reg.sheets = await listSheets(reg.spreadsheetId)
  return sheetId
}

function numberFormat(sheetId: number, startCol: number, endCol: number, pattern: string, type = 'NUMBER'): SheetRequest {
  return {
    repeatCell: {
      range: { sheetId, startRowIndex: 1, startColumnIndex: startCol, endColumnIndex: endCol },
      cell: { userEnteredFormat: { numberFormat: { type, pattern } } },
      fields: 'userEnteredFormat.numberFormat',
    },
  }
}

/** Un-bold every data row (the totals row moves as rows are added). */
function unboldBody(sheetId: number): SheetRequest {
  return {
    repeatCell: {
      range: { sheetId, startRowIndex: 1 },
      cell: { userEnteredFormat: { textFormat: { bold: false } } },
      fields: 'userEnteredFormat.textFormat.bold',
    },
  }
}

function boldRow(sheetId: number, rowIndex: number): SheetRequest {
  return {
    repeatCell: {
      range: { sheetId, startRowIndex: rowIndex, endRowIndex: rowIndex + 1 },
      cell: { userEnteredFormat: { textFormat: { bold: true } } },
      fields: 'userEnteredFormat.textFormat.bold',
    },
  }
}

function link(url: string | null | undefined, label: string): string {
  if (!url || !/^https:\/\//.test(url)) return ''
  return `=HYPERLINK("${url.replace(/"/g, '""')}","${label.replace(/"/g, '""')}")`
}

const round2 = (n: number) => Math.round(n * 100) / 100

// ── Month tab ───────────────────────────────────────────────────────────────────
export const MONTH_HEADER = [
  'Date paid', 'Reference', 'Type', 'Paid to', 'Payee TIN', 'Project', 'Purpose',
  'Goods / service', 'Amount paid (incl. VAT)', 'VAT', 'Before VAT', 'Withholding', 'Net paid',
  'Withholding receipt no.', 'Payment method', 'Bank transfer ref', 'BPV no.',
  'Receipt status', 'Supplier receipt no(s).', 'ERP status', 'Documents',
]

interface PrRow {
  reference: string | null
  purpose: string | null
  amount: number
  vat_amount: number | null
  amount_before_vat: number | null
  wht_amount: number | null
  net_payable: number | null
  supply_type: 'goods' | 'service' | null
  payment_method: PaymentMethod | null
  transaction_ref: string | null
  bpv_number: string | null
  wht_receipt_number: string | null
  receipt_status: ReceiptStatus | null
  status: PaymentStatus
  paid_at: string
  vendor: { name: string; tin: string | null } | null
  project: { name: string } | null
  receipts: { receipt_number: string; supplier_name: string; supplier_tin: string | null }[] | null
  documents: { kind: string; drive_url: string | null; created_at: string }[] | null
}

interface DcRow {
  reference: string | null
  payment_date: string
  amount: number
  payee_name: string
  reason_category: DeclarationReason
  reason: string
  place: string | null
  project: { name: string } | null
}

type Cell = string | number | null

/** All rows for one month, sorted by date. Exported for tests. */
export async function buildMonthRows(admin: SupabaseClient, ym: YearMonth): Promise<Cell[][]> {
  const b = monthBounds(ym)
  const [prs, dcs] = await Promise.all([
    admin.from('payment_requests')
      .select(`reference, purpose, amount, vat_amount, amount_before_vat, wht_amount, net_payable, supply_type,
        payment_method, transaction_ref, bpv_number, wht_receipt_number, receipt_status, status, paid_at,
        vendor:vendors(name, tin), project:projects(name),
        receipts:supplier_receipts(receipt_number, supplier_name, supplier_tin),
        documents:payment_documents(kind, drive_url, created_at)`)
      .in('status', ['paid', 'posted'])
      .gte('paid_at', b.startIso).lt('paid_at', b.endIso),
    admin.from('payment_declarations')
      .select('reference, payment_date, amount, payee_name, reason_category, reason, place, project:projects(name)')
      .eq('status', 'accepted').is('payment_request_id', null)
      .gte('payment_date', b.firstDay).lt('payment_date', b.nextFirstDay),
  ])
  if (prs.error) throw new Error(prs.error.message)
  if (dcs.error) throw new Error(dcs.error.message)

  const rows: { date: string; ref: string; cells: Cell[] }[] = []

  for (const pr of (prs.data ?? []) as unknown as PrRow[]) {
    const amount = Number(pr.amount)
    const vat = Number(pr.vat_amount ?? 0)
    const wht = Number(pr.wht_amount ?? 0)
    const before = pr.amount_before_vat != null ? Number(pr.amount_before_vat) : round2(amount - vat)
    const net = pr.net_payable != null ? Number(pr.net_payable) : round2(amount - wht)
    const receipts = pr.receipts ?? []
    const tin = pr.vendor?.tin || receipts.find((r) => r.supplier_tin)?.supplier_tin || ''
    const payee = pr.vendor?.name || receipts[0]?.supplier_name || ''
    // Prefer the supplier's invoice/receipt; otherwise any filed document.
    const docs = (pr.documents ?? []).filter((d) => d.drive_url)
    const main = docs.find((d) => d.kind === 'receipt' || d.kind === 'invoice') ?? docs[0]
    const date = addisDate(pr.paid_at)
    rows.push({
      date,
      ref: pr.reference ?? '',
      cells: [
        date,
        safeText(pr.reference),
        'Payment',
        safeText(payee),
        safeText(tin),
        safeText(pr.project?.name),
        safeText(pr.purpose),
        pr.supply_type === 'goods' ? 'Goods' : pr.supply_type === 'service' ? 'Service' : '',
        amount, vat, before, wht, net,
        safeText(pr.wht_receipt_number),
        pr.payment_method ? PAYMENT_METHOD_LABELS[pr.payment_method] ?? pr.payment_method : '',
        safeText(pr.transaction_ref),
        safeText(pr.bpv_number),
        pr.receipt_status ? RECEIPT_STATUS_LABELS[pr.receipt_status] ?? pr.receipt_status : '',
        safeText(receipts.map((r) => r.receipt_number).join(', ')),
        PAYMENT_STATUS_LABELS[pr.status] ?? pr.status,
        main ? link(main.drive_url, docs.length > 1 ? `Open (${docs.length} files)` : 'Open') : '',
      ],
    })
  }

  for (const dc of (dcs.data ?? []) as unknown as DcRow[]) {
    const amount = Number(dc.amount)
    const kind = DECLARATION_REASON_LABELS[dc.reason_category] ?? dc.reason_category
    rows.push({
      date: dc.payment_date,
      ref: dc.reference ?? '',
      cells: [
        dc.payment_date,
        safeText(dc.reference),
        'Declaration (no receipt)',
        safeText(dc.payee_name),
        '',
        safeText(dc.project?.name),
        safeText(`${kind}: ${dc.reason}${dc.place ? ` (${dc.place})` : ''}`),
        '',
        amount, 0, amount, 0, amount,
        '', '', '', '',
        RECEIPT_STATUS_LABELS.declared,
        '',
        'Accepted',
        '',
      ],
    })
  }

  rows.sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref))
  return rows.map((r) => r.cells)
}

async function syncMonthTab(admin: SupabaseClient, reg: Register, ym: YearMonth): Promise<number> {
  const title = monthTabTitle(ym.month)
  const index = 1 + reg.sheets.filter((s) => (monthOfTab(s.title) ?? 99) < ym.month).length
  const sheetId = await ensureTab(reg, title, index)
  const rows = await buildMonthRows(admin, ym)

  const n = rows.length
  const sum = (col: string) => (n ? `=SUM(${col}2:${col}${n + 1})` : 0)
  const totalRow: Cell[] = ['', 'TOTAL', `${n} item${n === 1 ? '' : 's'}`, '', '', '', '', '',
    sum('I'), sum('J'), sum('K'), sum('L'), sum('M')]
  const note: Cell[] = [`Updated from the ERP on ${addisNow()} (Addis Ababa). Edits made here are overwritten; change the record in the ERP instead.`]
  const values: Cell[][] = [MONTH_HEADER, ...rows, [], totalRow, note]

  await clearRange(reg.spreadsheetId, a1(title, 'A:Z'))
  await writeValues(reg.spreadsheetId, a1(title, 'A1'), values)
  await batchUpdate(reg.spreadsheetId, [
    unboldBody(sheetId),
    numberFormat(sheetId, 0, 1, 'yyyy-mm-dd', 'DATE'),
    numberFormat(sheetId, 8, 13, '#,##0.00'),
    boldRow(sheetId, n + 2),
    { autoResizeDimensions: { dimensions: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: MONTH_HEADER.length } } },
  ])
  return n
}

// ── Projects tab ────────────────────────────────────────────────────────────────
export const PROJECTS_HEADER = [
  'Project', 'Status', 'Project lead', 'Budget', 'Paid', 'Committed (approved, not paid)',
  'Declared (no payment)', 'Declared, awaiting approval', 'Spent (paid + declared)', 'Budget left',
  'Paid with receipt', 'Paid, declared', 'Payments missing a receipt', 'VAT paid', 'Withholding',
]

interface CostRow {
  project_id: string
  project_name: string
  project_status: string | null
  budget: number | null
  committed: number
  paid: number
  paid_receipted: number
  paid_declared: number
  paid_missing_receipt: number
  vat_paid: number
  wht_withheld: number
  declared_direct: number
  declared_direct_pending: number
}

/** Exported for tests. */
export async function buildProjectRows(admin: SupabaseClient): Promise<Cell[][]> {
  const [{ data: costs, error }, { data: projects }] = await Promise.all([
    admin.from('project_costs').select('*').order('project_name'),
    admin.from('projects').select('id, lead:profiles!projects_lead_id_fkey(name)'),
  ])
  if (error) throw new Error(error.message)
  const leads = new Map(((projects ?? []) as unknown as { id: string; lead: { name: string } | null }[])
    .map((p) => [p.id, p.lead?.name ?? '']))

  return ((costs ?? []) as CostRow[]).map((c) => {
    const paid = Number(c.paid)
    const committed = Number(c.committed)
    const declared = Number(c.declared_direct)
    const budget = c.budget != null ? Number(c.budget) : null
    return [
      safeText(c.project_name),
      safeText(c.project_status),
      safeText(leads.get(c.project_id)),
      budget ?? '',
      paid,
      committed,
      declared,
      Number(c.declared_direct_pending),
      round2(paid + declared),
      budget != null ? round2(budget - paid - committed - declared) : '',
      Number(c.paid_receipted),
      Number(c.paid_declared),
      Number(c.paid_missing_receipt),
      Number(c.vat_paid),
      Number(c.wht_withheld),
    ]
  })
}

async function syncProjectsTab(admin: SupabaseClient, reg: Register): Promise<void> {
  const sheetId = await ensureTab(reg, PROJECTS_TAB, 0)
  const rows = await buildProjectRows(admin)
  const n = rows.length
  const sum = (col: string) => (n ? `=SUM(${col}2:${col}${n + 1})` : 0)
  const totalRow: Cell[] = ['TOTAL', '', '', sum('D'), sum('E'), sum('F'), sum('G'), sum('H'), sum('I'), sum('J'),
    sum('K'), sum('L'), sum('M'), sum('N'), sum('O')]
  const note: Cell[] = [`Totals to date across all years. Updated from the ERP on ${addisNow()} (Addis Ababa).`]

  await clearRange(reg.spreadsheetId, a1(PROJECTS_TAB, 'A:Z'))
  await writeValues(reg.spreadsheetId, a1(PROJECTS_TAB, 'A1'), [PROJECTS_HEADER, ...rows, [], totalRow, note])
  await batchUpdate(reg.spreadsheetId, [
    unboldBody(sheetId),
    numberFormat(sheetId, 3, 12, '#,##0.00'),
    numberFormat(sheetId, 12, 13, '0'),
    numberFormat(sheetId, 13, 15, '#,##0.00'),
    boldRow(sheetId, n + 2),
    { autoResizeDimensions: { dimensions: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: PROJECTS_HEADER.length } } },
  ])
}

// ── Public entry points ─────────────────────────────────────────────────────────
export interface SyncResult {
  ok: boolean
  year?: number
  url?: string
  rows?: Record<string, number>
  error?: string
  skipped?: string
}

/**
 * Rewrite the given month tabs and the Projects tab. Months are grouped by
 * year (one spreadsheet each). Never throws; the outcome is stored on the
 * year's expense_registers row.
 */
export async function syncExpenseRegister(admin: SupabaseClient, months: YearMonth[] = [addisYearMonth()]): Promise<SyncResult[]> {
  if (!isDriveConfigured()) return [{ ok: false, skipped: 'GOOGLE_SERVICE_ACCOUNT_JSON is not set' }]

  const unique = new Map<string, YearMonth>()
  for (const m of months) unique.set(`${m.year}-${m.month}`, m)
  const byYear = new Map<number, YearMonth[]>()
  for (const m of unique.values()) byYear.set(m.year, [...(byYear.get(m.year) ?? []), m])

  const results: SyncResult[] = []
  for (const [year, list] of byYear) {
    let reg: Register | null = null
    try {
      reg = await ensureRegister(admin, year)
      await syncProjectsTab(admin, reg)
      const rows: Record<string, number> = {}
      for (const m of list.sort((a, b) => a.month - b.month)) {
        rows[monthTabTitle(m.month)] = await syncMonthTab(admin, reg, m)
      }
      await admin.from('expense_registers')
        .update({ last_synced_at: new Date().toISOString(), last_error: null }).eq('year', year)
      results.push({ ok: true, year, url: reg.url, rows })
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).slice(0, 500)
      if (reg) await admin.from('expense_registers').update({ last_error: error }).eq('year', year)
      results.push({ ok: false, year, url: reg?.url, error })
    }
  }
  return results
}

/**
 * Refresh the register after the response is sent (best effort).
 * Pass the dates whose months changed (paid_at, payment_date…); with none,
 * the current month is refreshed (the Projects tab always is).
 */
export function scheduleRegisterSync(admin: SupabaseClient, dates: (string | null | undefined)[] = []) {
  runLater(() => syncExpenseRegister(admin, monthsOf(dates)))
}

/** Same, for a payment request whose paid month is looked up after the response. */
export function scheduleRegisterSyncForRequest(admin: SupabaseClient, requestId: string, extraDates: (string | null | undefined)[] = []) {
  runLater(async () => {
    const { data } = await admin.from('payment_requests').select('paid_at').eq('id', requestId).maybeSingle()
    await syncExpenseRegister(admin, monthsOf([data?.paid_at, ...extraDates]))
  })
}

function monthsOf(dates: (string | null | undefined)[]): YearMonth[] {
  const months = dates.filter((d): d is string => !!d).map((d) => addisYearMonth(d))
  return months.length ? months : [addisYearMonth()]
}

function runLater(job: () => Promise<unknown>) {
  if (!isDriveConfigured()) return
  const safe = () => job().then(() => {}, () => {})
  try {
    after(safe)
  } catch {
    // Outside a request scope (scripts/tests): run now.
    void safe()
  }
}
