/**
 * Customers, sales invoices and collections (Phase 3a).
 *
 * Invoices are issued on the fiscal machine / invoice pad; the ERP records
 * them. Collections are recorded on the web app by finance only. Every write
 * goes through the service-role client after the caller's role is checked;
 * allocation rules (same customer, no over-allocation, voids) are enforced by
 * the database (migration 0010) so they hold whatever the entry point.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { PAYMENT_BUCKET } from '@/lib/finance-storage'
import { ensureFolder, isDriveConfigured, uploadFile } from '@/lib/google/drive'
import { DEFAULT_TAX_SETTINGS, type SupplyType, type TaxSettings } from '@/types/finance'
import {
  allocateOldestFirst, COLLECTION_METHODS, expectedWithholding, SALES_DOCUMENT_KINDS,
  type CollectionMethod, type SalesDocument, type SalesDocumentKind, type SalesInvoice,
} from '@/types/sales'

export const SALES_ROLES = ['finance', 'finance_manager', 'admin']

export const INVOICE_SELECT = `*,
  customer:customers(id, name, tin),
  project:projects(id, name),
  documents:sales_documents(*),
  allocations:collection_allocations(amount, collection:collections(id, reference, received_date, status))`

export const COLLECTION_SELECT = `*,
  customer:customers(id, name),
  bank_account:bank_accounts(id, name),
  allocations:collection_allocations(amount, invoice:sales_invoices(id, invoice_number)),
  documents:sales_documents(*)`

type Fail = { ok: false; status: number; error: string }
type Ok<T> = { ok: true; data: T }
export type Result<T> = Ok<T> | Fail
const fail = (status: number, error: string): Fail => ({ ok: false, status, error })

/** Signed-in finance user, or a ready-made error response. */
export async function requireSalesUser(): Promise<{ userId: string; role: string } | NextResponse> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: profile } = await supabase.from('profiles').select('role, status').eq('id', user.id).single()
  if (!profile || profile.status !== 'active' || !SALES_ROLES.includes(profile.role)) {
    return NextResponse.json({ error: 'Only finance, the finance manager or the GM can do this' }, { status: 403 })
  }
  return { userId: user.id, role: profile.role }
}

export function respond<T>(r: Result<T>, okStatus = 200): NextResponse {
  return r.ok ? NextResponse.json(r.data, { status: okStatus }) : NextResponse.json({ error: r.error }, { status: r.status })
}

/** Turn a database error into a message a person can act on. */
function dbError(e: { code?: string; message: string; details?: string | null }): Fail {
  if (e.code === '23505') {
    if (e.message.includes('sales_invoices_number')) return fail(409, 'That invoice number is already recorded.')
    if (e.message.includes('transaction_ref')) return fail(409, 'That transaction reference is already recorded on another collection.')
    if (e.message.includes('customers_name')) return fail(409, 'A customer with that name already exists.')
    if (e.message.includes('customers_tin')) return fail(409, 'A customer with that TIN already exists.')
    return fail(409, 'Already recorded.')
  }
  if (e.code === '23514') {
    if (e.message.includes('collections_wht_certificate')) return fail(400, 'Enter the withholding certificate number.')
    if (e.message.includes('collections_amount_positive')) return fail(400, 'Enter the amount received.')
    return fail(400, e.message)
  }
  return fail(500, e.message)
}

const money = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v.replace(/,/g, '')) : Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))

async function taxSettings(admin: SupabaseClient): Promise<TaxSettings> {
  const { data } = await admin.from('tax_settings').select('*').maybeSingle()
  return { ...DEFAULT_TAX_SETTINGS, ...(data ?? {}) }
}

// ── Customers ───────────────────────────────────────────────────────────────
export async function saveCustomer(body: Record<string, unknown>, userId: string, id?: string): Promise<Result<unknown>> {
  const name = text(body.name)
  if (!name) return fail(400, 'Customer name is required')
  const tin = text(body.tin)?.replace(/\s/g, '') ?? null
  if (tin && !/^\d{9,13}$/.test(tin)) return fail(400, 'TIN must be 9 to 13 digits')
  const row = {
    name,
    tin,
    phone: text(body.phone),
    email: text(body.email),
    address: text(body.address),
    withholds_tax: body.withholds_tax === true,
    lead_id: text(body.lead_id),
    notes: text(body.notes),
  }
  const admin = financeAdminClient()
  const q = id
    ? admin.from('customers').update({ ...row, updated_at: new Date().toISOString() }).eq('id', id)
    : admin.from('customers').insert({ ...row, created_by: userId })
  const { data, error } = await q.select().single()
  if (error) return dbError(error)
  return { ok: true, data }
}

// ── Invoices ────────────────────────────────────────────────────────────────
export async function createInvoice(body: Record<string, unknown>, userId: string): Promise<Result<SalesInvoice>> {
  const number = text(body.invoice_number)
  if (!number) return fail(400, 'Invoice number is required (as printed on the machine or pad invoice)')
  if (!isDate(body.invoice_date)) return fail(400, 'Invoice date is required')
  if (body.invoice_date > new Date().toISOString().slice(0, 10)) return fail(400, 'Invoice date cannot be in the future')
  if (body.due_date != null && body.due_date !== '' && !isDate(body.due_date)) return fail(400, 'Due date is not a valid date')
  const dueDate = isDate(body.due_date) ? body.due_date : null
  if (dueDate && dueDate < body.invoice_date) return fail(400, 'Due date cannot be before the invoice date')
  const customerId = text(body.customer_id)
  if (!customerId) return fail(400, 'Customer is required')
  const description = text(body.description)
  if (!description) return fail(400, 'Description is required')
  const base = money(body.amount_before_vat)
  if (base == null || base <= 0) return fail(400, 'Amount before VAT must be greater than zero')
  const vat = money(body.vat_amount ?? 0)
  if (vat == null || vat < 0) return fail(400, 'VAT cannot be negative')
  const supplyType = (['goods', 'service'].includes(body.supply_type as string) ? body.supply_type : null) as SupplyType | null

  const admin = financeAdminClient()
  const { data: customer } = await admin.from('customers').select('id, withholds_tax').eq('id', customerId).maybeSingle()
  if (!customer) return fail(404, 'Customer not found')
  const wht = expectedWithholding(base, supplyType, customer.withholds_tax, await taxSettings(admin))

  const { data, error } = await admin.from('sales_invoices').insert({
    invoice_number: number,
    invoice_date: body.invoice_date,
    due_date: dueDate,
    customer_id: customerId,
    project_id: text(body.project_id),
    revenue_coa_code: text(body.revenue_coa_code),
    supply_type: supplyType,
    description,
    amount_before_vat: base,
    vat_amount: vat,
    wht_expected: wht,
    created_by: userId,
  }).select(INVOICE_SELECT).single()
  if (error) return dbError(error)
  return { ok: true, data: data as unknown as SalesInvoice }
}

export async function voidInvoice(id: string, reason: unknown): Promise<Result<SalesInvoice>> {
  const why = text(reason)
  if (!why) return fail(400, 'Give a reason for voiding the invoice')
  const admin = financeAdminClient()
  const { data: inv } = await admin.from('sales_invoices').select('status').eq('id', id).maybeSingle()
  if (!inv) return fail(404, 'Invoice not found')
  if (inv.status === 'void') return fail(409, 'This invoice is already void')
  const { data, error } = await admin.from('sales_invoices')
    .update({ status: 'void', void_reason: why, updated_at: new Date().toISOString() })
    .eq('id', id).select(INVOICE_SELECT).single()
  if (error) return dbError(error)
  return { ok: true, data: data as unknown as SalesInvoice }
}

// ── Collections ─────────────────────────────────────────────────────────────
export async function createCollection(body: Record<string, unknown>, userId: string): Promise<Result<unknown>> {
  const customerId = text(body.customer_id)
  if (!customerId) return fail(400, 'Customer is required')
  if (!isDate(body.received_date)) return fail(400, 'Date received is required')
  if (body.received_date > new Date().toISOString().slice(0, 10)) return fail(400, 'Date received cannot be in the future')
  const amount = money(body.amount ?? 0)
  const wht = money(body.wht_amount ?? 0)
  if (amount == null || amount < 0 || wht == null || wht < 0) return fail(400, 'Amounts cannot be negative')
  if (amount + wht <= 0) return fail(400, 'Enter the amount received')
  const certificate = text(body.wht_certificate_number)
  if (wht > 0 && !certificate) return fail(400, 'Enter the withholding certificate number')
  const method = (body.method ?? 'bank_transfer') as CollectionMethod
  if (!COLLECTION_METHODS.includes(method)) return fail(400, 'Unknown payment method')
  const bankAccount = text(body.bank_account_id)
  if (['bank_transfer', 'check'].includes(method) && !bankAccount) return fail(400, 'Choose the bank account the money went into')

  const admin = financeAdminClient()
  let allocations: { invoice_id: string; amount: number }[]
  if (Array.isArray(body.allocations)) {
    allocations = []
    for (const a of body.allocations as { invoice_id?: unknown; amount?: unknown }[]) {
      const amt = money(a?.amount)
      const inv = text(a?.invoice_id)
      if (!inv || amt == null || amt < 0) return fail(400, 'Each allocation needs an invoice and an amount')
      if (amt > 0) allocations.push({ invoice_id: inv, amount: amt })
    }
    const total = allocations.reduce((s, a) => s + a.amount, 0)
    if (total > amount + wht + 0.01) return fail(400, 'You allocated more than was received (cash + withholding)')
  } else {
    // Default: settle the customer's oldest open invoices first.
    const { data: open } = await admin.from('sales_invoices')
      .select('id, invoice_date, invoice_number, total, amount_settled, status')
      .eq('customer_id', customerId).in('status', ['open', 'partly_paid'])
    allocations = allocateOldestFirst((open ?? []) as SalesInvoice[], amount + wht)
  }

  const { data: id, error } = await admin.rpc('record_collection', {
    p_customer: customerId,
    p_received: body.received_date,
    p_amount: amount,
    p_wht: wht,
    p_wht_certificate: certificate,
    p_method: method,
    p_bank_account: bankAccount,
    p_transaction_ref: text(body.transaction_ref),
    p_notes: text(body.notes),
    p_by: userId,
    p_allocations: allocations,
  })
  if (error) return dbError(error)
  const { data } = await admin.from('collections').select(COLLECTION_SELECT).eq('id', id as string).single()
  return { ok: true, data }
}

export async function voidCollection(id: string, reason: unknown): Promise<Result<unknown>> {
  const why = text(reason)
  if (!why) return fail(400, 'Give a reason for voiding the collection')
  const admin = financeAdminClient()
  const { data: col } = await admin.from('collections').select('status').eq('id', id).maybeSingle()
  if (!col) return fail(404, 'Collection not found')
  if (col.status === 'void') return fail(409, 'This collection is already void')
  const { data, error } = await admin.from('collections')
    .update({ status: 'void', void_reason: why }).eq('id', id).select(COLLECTION_SELECT).single()
  if (error) return dbError(error)
  return { ok: true, data }
}

// ── Copies (invoice copy, payment proof, WHT certificate) ───────────────────
/**
 * Attach an uploaded file. The path must be one this user uploaded through
 * /api/finance/payment-requests/upload with request_id "sales".
 */
export async function addSalesDocument(
  input: { invoiceId?: string | null; collectionId?: string | null; kind: unknown; path: unknown; name: unknown; mime?: unknown },
  userId: string,
): Promise<Result<SalesDocument>> {
  const path = text(input.path)
  if (!path || !path.startsWith(`sales/${userId}/`) || path.includes('..')) return fail(400, 'Upload the file first')
  const kind = input.kind as SalesDocumentKind
  if (!SALES_DOCUMENT_KINDS.includes(kind)) return fail(400, 'Unknown document type')
  if (!input.invoiceId && !input.collectionId) return fail(400, 'Attach it to an invoice or a collection')
  const admin = financeAdminClient()
  const { data, error } = await admin.from('sales_documents').insert({
    invoice_id: input.invoiceId ?? null,
    collection_id: input.collectionId ?? null,
    kind,
    url: path,
    file_name: text(input.name) ?? path.split('/').pop()!,
    mime_type: text(input.mime),
    uploaded_by: userId,
  }).select().single()
  if (error) return dbError(error)
  return { ok: true, data: data as SalesDocument }
}

/** Signed URLs for a list of rows that carry `documents`. */
export async function signSalesDocuments<T extends { documents?: SalesDocument[] }>(admin: SupabaseClient, rows: T[]): Promise<T[]> {
  return Promise.all(rows.map(async (r) => {
    if (!r.documents?.length) return r
    const documents = await Promise.all(r.documents.map(async (d) => {
      const { data } = await admin.storage.from(PAYMENT_BUCKET).createSignedUrl(d.url, 3600)
      return { ...d, signed_url: data?.signedUrl }
    }))
    return { ...r, documents }
  }))
}

// ── Drive filing ────────────────────────────────────────────────────────────
const SALES_FOLDER: Record<SalesDocumentKind, string> = {
  sales_invoice: 'accounts_receivable',
  wht_certificate: 'accounts_receivable',
  customer_payment: 'cash_bank',
  other: 'accounts_receivable',
}

function slug(s: string, max = 40): string {
  return s.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, max) || 'file'
}

/** Copy one sales document to Drive (AR or Cash & bank / YYYY / MM). Never throws. */
export async function fileSalesDocument(admin: SupabaseClient, documentId: string): Promise<void> {
  if (!isDriveConfigured()) return
  const { data } = await admin.from('sales_documents')
    .select(`*, invoice:sales_invoices(invoice_number, invoice_date, customer:customers(name)),
      collection:collections(reference, received_date, customer:customers(name))`)
    .eq('id', documentId).single()
  if (!data) return
  const doc = data as SalesDocument & { drive_attempts: number
    invoice: { invoice_number: string; invoice_date: string; customer: { name: string } | null } | null
    collection: { reference: string; received_date: string; customer: { name: string } | null } | null }
  try {
    const { data: blob, error: dlErr } = await admin.storage.from(PAYMENT_BUCKET).download(doc.url)
    if (dlErr || !blob) throw new Error(`Could not read the stored file: ${dlErr?.message ?? 'missing'}`)
    const { data: base } = await admin.from('drive_folders').select('folder_id').eq('kind', SALES_FOLDER[doc.kind]).maybeSingle()
    if (!base?.folder_id) throw new Error(`No Drive folder configured for "${SALES_FOLDER[doc.kind]}"`)
    const date = doc.invoice?.invoice_date ?? doc.collection?.received_date ?? doc.created_at.slice(0, 10)
    let folder = (await ensureFolder(base.folder_id, date.slice(0, 4))).id
    folder = (await ensureFolder(folder, date.slice(5, 7))).id
    const ref = doc.invoice?.invoice_number ?? doc.collection?.reference ?? 'SALES'
    const customer = doc.invoice?.customer?.name ?? doc.collection?.customer?.name
    const ext = doc.file_name.match(/\.[a-zA-Z0-9]{1,6}$/)?.[0]?.toLowerCase() ?? ''
    const file = await uploadFile({
      folderId: folder,
      name: [slug(ref), doc.kind, customer ? slug(customer) : null, date].filter(Boolean).join('_') + ext,
      mimeType: doc.mime_type || blob.type || 'application/octet-stream',
      data: Buffer.from(await blob.arrayBuffer()),
      description: `EverSpark ERP · ${ref} · original file: ${doc.file_name}`,
    })
    await admin.from('sales_documents').update({
      drive_status: 'filed', drive_file_id: file.id,
      drive_url: file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view`,
      drive_error: null, drive_attempts: doc.drive_attempts + 1,
    }).eq('id', doc.id)
  } catch (e) {
    await admin.from('sales_documents').update({
      drive_status: 'failed',
      drive_error: (e instanceof Error ? e.message : String(e)).slice(0, 500),
      drive_attempts: doc.drive_attempts + 1,
    }).eq('id', doc.id)
  }
}

export async function processPendingSalesDriveFiles(admin: SupabaseClient, limit = 20): Promise<number> {
  if (!isDriveConfigured()) return 0
  const { data } = await admin.from('sales_documents').select('id')
    .in('drive_status', ['pending', 'failed']).lt('drive_attempts', 5)
    .order('created_at', { ascending: true }).limit(limit)
  for (const row of data ?? []) await fileSalesDocument(admin, row.id)
  return data?.length ?? 0
}
