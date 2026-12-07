/**
 * Customers, sales invoices (recorded from the fiscal machine / invoice pad)
 * and collections (money received against them). Pure helpers live here so
 * they can be tested without Supabase.
 */
import { computeWithholding, DEFAULT_TAX_SETTINGS, type SupplyType, type TaxSettings } from '@/types/finance'

export type InvoiceStatus = 'open' | 'partly_paid' | 'paid' | 'void'
export type CollectionMethod = 'bank_transfer' | 'check' | 'cash' | 'telebirr' | 'other'
export type SalesDocumentKind = 'sales_invoice' | 'customer_payment' | 'wht_certificate' | 'other'

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  open: 'Open',
  partly_paid: 'Partly paid',
  paid: 'Paid',
  void: 'Void',
}

export const COLLECTION_METHOD_LABELS: Record<CollectionMethod, string> = {
  bank_transfer: 'Bank transfer',
  check: 'Cheque',
  cash: 'Cash',
  telebirr: 'telebirr',
  other: 'Other',
}
export const COLLECTION_METHODS = Object.keys(COLLECTION_METHOD_LABELS) as CollectionMethod[]

export const SALES_DOCUMENT_LABELS: Record<SalesDocumentKind, string> = {
  sales_invoice: 'Invoice copy',
  customer_payment: 'Payment proof',
  wht_certificate: 'Withholding certificate',
  other: 'Other',
}
export const SALES_DOCUMENT_KINDS = Object.keys(SALES_DOCUMENT_LABELS) as SalesDocumentKind[]

export interface BankAccount {
  id: string
  name: string
  bank: string
  account_number: string | null
  coa_code: string | null
  currency: string
  is_active: boolean
}

export interface Customer {
  id: string
  name: string
  tin: string | null
  phone: string | null
  email: string | null
  address: string | null
  withholds_tax: boolean
  lead_id: string | null
  notes: string | null
  created_at: string
}

export interface SalesDocument {
  id: string
  invoice_id: string | null
  collection_id: string | null
  kind: SalesDocumentKind
  url: string
  file_name: string
  mime_type: string | null
  drive_status: 'pending' | 'filed' | 'failed'
  drive_url: string | null
  created_at: string
  signed_url?: string
}

export interface SalesInvoice {
  id: string
  invoice_number: string
  invoice_date: string
  due_date: string | null
  customer_id: string
  project_id: string | null
  revenue_coa_code: string | null
  supply_type: SupplyType | null
  description: string
  amount_before_vat: number
  vat_amount: number
  total: number
  wht_expected: number
  amount_settled: number
  status: InvoiceStatus
  void_reason: string | null
  created_at: string
  customer?: { id: string; name: string; tin: string | null } | null
  project?: { id: string; name: string } | null
  documents?: SalesDocument[]
  allocations?: { amount: number; collection: Pick<Collection, 'id' | 'reference' | 'received_date' | 'status'> | null }[]
}

export interface Collection {
  id: string
  reference: string | null
  customer_id: string
  received_date: string
  amount: number
  wht_amount: number
  wht_certificate_number: string | null
  method: CollectionMethod
  bank_account_id: string | null
  transaction_ref: string | null
  notes: string | null
  status: 'active' | 'void'
  void_reason: string | null
  created_at: string
  customer?: { id: string; name: string } | null
  bank_account?: { id: string; name: string } | null
  allocations?: { amount: number; invoice: Pick<SalesInvoice, 'id' | 'invoice_number'> | null }[]
  documents?: SalesDocument[]
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** What is still owed on an invoice (total less cash + withholding already allocated). */
export function invoiceBalance(inv: Pick<SalesInvoice, 'total' | 'amount_settled' | 'status'>): number {
  if (inv.status === 'void') return 0
  return Math.max(0, round2(Number(inv.total) - Number(inv.amount_settled)))
}

/**
 * Withholding the customer is expected to deduct: 3% of the amount before VAT
 * when the customer is a withholding agent and the supply is over the threshold.
 */
export function expectedWithholding(
  amountBeforeVat: number,
  supplyType: SupplyType | null,
  customerWithholds: boolean,
  s: TaxSettings = DEFAULT_TAX_SETTINGS,
): number {
  if (!customerWithholds) return 0
  return computeWithholding(amountBeforeVat, 0, supplyType, s).wht
}

/** Unallocated part of a collection (an advance / credit until allocated). */
export function collectionUnallocated(c: Pick<Collection, 'amount' | 'wht_amount' | 'allocations' | 'status'>): number {
  if (c.status === 'void') return 0
  const used = (c.allocations ?? []).reduce((s, a) => s + Number(a.amount), 0)
  return Math.max(0, round2(Number(c.amount) + Number(c.wht_amount) - used))
}

/**
 * Spread `available` (cash + withholding) over open invoices, oldest first.
 * Returns only non-zero allocations; anything left over stays unallocated.
 */
export function allocateOldestFirst(
  invoices: Pick<SalesInvoice, 'id' | 'invoice_date' | 'invoice_number' | 'total' | 'amount_settled' | 'status'>[],
  available: number,
): { invoice_id: string; amount: number }[] {
  let left = round2(available)
  const out: { invoice_id: string; amount: number }[] = []
  const open = invoices
    .filter((i) => i.status !== 'void' && invoiceBalance(i) > 0)
    .sort((a, b) => a.invoice_date.localeCompare(b.invoice_date) || a.invoice_number.localeCompare(b.invoice_number))
  for (const inv of open) {
    if (left <= 0) break
    const amount = round2(Math.min(left, invoiceBalance(inv)))
    if (amount > 0) {
      out.push({ invoice_id: inv.id, amount })
      left = round2(left - amount)
    }
  }
  return out
}

/** Days past due (0 when not due, paid or void). */
export function daysOverdue(inv: Pick<SalesInvoice, 'due_date' | 'status' | 'total' | 'amount_settled'>, today: string): number {
  if (!inv.due_date || inv.status === 'void' || inv.status === 'paid') return 0
  const d = (Date.parse(today) - Date.parse(inv.due_date)) / 86_400_000
  return d > 0 ? Math.floor(d) : 0
}
