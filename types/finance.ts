import type { Profile } from './index'

// ── Enums (mirror the Postgres enums in supabase/migrations/0001) ──────────
export type PaymentStatus =
  | 'draft'
  | 'submitted'
  | 'clarification'
  | 'approved'
  | 'rejected'
  | 'processing'
  | 'paid'
  | 'posted'
  | 'cancelled'

export type PaymentMethod =
  | 'bank_transfer'
  | 'check'
  | 'telebirr'
  | 'petty_cash'
  | 'other'

export type DocumentKind =
  | 'proforma'
  | 'invoice'
  | 'receipt'
  | 'grn'
  | 'pra'
  | 'bpv'
  | 'bank_advice'
  | 'contract'
  | 'bank_screenshot'
  | 'withholding_receipt'
  | 'declaration'
  | 'other'

export type SourceChannel = 'web' | 'telegram'

/**
 * Purchases go through Telegram and are shared in the company group.
 * The others are sensitive: web app only, never posted to the group.
 */
export type PaymentCategory = 'purchase' | 'per_diem' | 'accommodation' | 'payroll' | 'other'

export const PAYMENT_CATEGORY_LABELS: Record<PaymentCategory, string> = {
  purchase: 'Purchase',
  per_diem: 'Per diem',
  accommodation: 'Accommodation',
  payroll: 'Payroll',
  other: 'Other',
}

/**
 * Can someone with `actorRole` approve a request routed to `routedRole`?
 * The routed role itself, the finance manager for anything routed to finance,
 * and the admin (who then may not pay it).
 */
export function canApproveRoute(actorRole: string, routedRole: string | null | undefined): boolean {
  const routed = routedRole || 'finance'
  if (actorRole === 'admin' || actorRole === routed) return true
  return actorRole === 'finance_manager' && routed === 'finance'
}

// Actions the status machine understands (web PATCH + Telegram callbacks).
export type PaymentAction =
  | 'approve'
  | 'reject'
  | 'clarify'
  | 'pay'
  | 'post'
  | 'cancel'
  | 'reply' // requester answers a clarification → back to submitted

// ── Reference data ─────────────────────────────────────────────────────────
export interface CostCenter {
  id: string
  code: string
  name: string
  created_at: string
}

export type AccountClass = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'

export interface ChartAccount {
  code: string
  name: string
  class: AccountClass
  created_at?: string
}

export interface Vendor {
  id: string
  name: string
  tin: string | null
  phone: string | null
  email: string | null
  bank_name: string | null
  bank_account: string | null
  created_by: string | null
  created_at: string
}

export interface ApprovalThreshold {
  id: string
  kind: 'payment' | 'credit'
  min_amount: number
  max_amount: number
  required_role: string
  requires_check: boolean
  created_at?: string
}

// ── Core records ───────────────────────────────────────────────────────────
export interface PaymentRequest {
  id: string
  reference: string | null
  requester_id: string
  amount: number
  currency: string
  purpose: string
  vendor_id: string | null
  project_id: string | null
  cost_center_id: string | null
  coa_code: string | null
  payment_method: PaymentMethod | null
  requires_check: boolean
  is_project_related: boolean
  status: PaymentStatus
  current_approver_role: string | null
  approved_by: string | null
  approved_at: string | null
  rejected_reason: string | null
  paid_by: string | null
  paid_at: string | null
  bpv_number: string | null
  bank_advice_ref: string | null
  posted_by: string | null
  posted_at: string | null
  external_journal_ref: string | null
  source_channel: SourceChannel
  category: PaymentCategory
  supply_type: SupplyType | null
  amount_before_vat: number | null
  vat_amount: number
  wht_amount: number
  net_payable: number | null
  wht_receipt_number: string | null
  transaction_ref: string | null
  /** Bank / cash account it was paid from (migration 0011) */
  bank_account_id?: string | null
  /** Trip details for per diem / accommodation (migration 0012) */
  details?: { traveller?: string; destination?: string; from?: string; to?: string; days?: number; nights?: number } | null
  payroll_run_id?: string | null
  receipt_status: ReceiptStatus
  created_at: string
  updated_at: string
  // Joined (optional)
  requester?: Pick<Profile, 'id' | 'name' | 'role'>
  approver?: Pick<Profile, 'id' | 'name'>
  payer?: Pick<Profile, 'id' | 'name'>
  vendor?: Vendor
  project?: { id: string; name: string } | null
  cost_center?: CostCenter | null
  documents?: PaymentDocument[]
  events?: PaymentEvent[]
  receipts?: SupplierReceipt[]
  declarations?: PaymentDeclaration[]
}

export interface PaymentDocument {
  id: string
  payment_request_id: string
  kind: DocumentKind
  url: string          // storage object path (private bucket)
  file_name: string
  uploaded_by: string | null
  created_at: string
  drive_status?: 'pending' | 'filed' | 'failed' | 'skipped'
  drive_url?: string | null
  drive_error?: string | null
  signed_url?: string  // populated by the API when returning documents
  uploader?: Pick<Profile, 'id' | 'name'>
}

export interface PaymentEvent {
  id: string
  payment_request_id: string
  actor_id: string | null
  action: string
  from_status: PaymentStatus | null
  to_status: PaymentStatus | null
  note: string | null
  created_at: string
  actor?: Pick<Profile, 'id' | 'name'>
}

export type SupplyType = 'goods' | 'service'
export type ReceiptStatus = 'pending' | 'matched' | 'declared' | 'declared_rejected'

export interface SupplierReceipt {
  id: string
  payment_request_id: string
  supplier_name: string
  supplier_tin: string | null
  receipt_number: string
  receipt_date: string
  amount_before_vat: number
  vat_amount: number
  total: number
  document_id: string | null
  created_by: string | null
  created_at: string
}

export type DeclarationStatus = 'submitted' | 'lead_approved' | 'accepted' | 'rejected'
export type DeclarationReason = 'casual_labour' | 'local_transport' | 'site_fee' | 'loading' | 'other'

export interface PaymentDeclaration {
  id: string
  reference: string | null
  payment_request_id: string | null
  project_id: string | null
  declared_by: string
  payment_date: string
  amount: number
  payee_name: string
  payee_phone: string | null
  place: string | null
  reason_category: DeclarationReason
  reason: string
  evidence_path: string | null
  evidence_name: string | null
  status: DeclarationStatus
  possible_split: boolean
  lead_approved_by: string | null
  lead_approved_at: string | null
  accepted_by: string | null
  accepted_at: string | null
  rejected_reason: string | null
  created_at: string
  declarer?: Pick<Profile, 'id' | 'name'>
  project?: { id: string; name: string; lead_id: string | null } | null
  evidence_url?: string
}

export interface TaxSettings {
  vat_rate: number
  wht_rate: number
  wht_service_threshold: number
  wht_goods_threshold: number
  declaration_limit: number
}

export const DEFAULT_TAX_SETTINGS: TaxSettings = {
  vat_rate: 0.15,
  wht_rate: 0.03,
  wht_service_threshold: 10000,
  wht_goods_threshold: 20000,
  declaration_limit: 3000,
}

/** Mirrors public.payment_requests_compute_tax() so the form can preview it. */
export function computeWithholding(
  amount: number,
  vatAmount: number,
  supplyType: SupplyType | null,
  s: TaxSettings = DEFAULT_TAX_SETTINGS,
): { base: number; wht: number; net: number } {
  const base = Math.max(0, amount - (vatAmount || 0))
  const threshold = supplyType === 'service' ? s.wht_service_threshold
    : supplyType === 'goods' ? s.wht_goods_threshold : null
  const wht = threshold !== null && base > threshold ? Math.round(base * s.wht_rate * 100) / 100 : 0
  return { base, wht, net: amount - wht }
}

export const RECEIPT_STATUS_LABELS: Record<ReceiptStatus, string> = {
  pending: 'Receipt pending',
  matched: 'Receipt matched',
  declared: 'Declared, no receipt',
  declared_rejected: 'Declaration rejected',
}

export const DECLARATION_REASON_LABELS: Record<DeclarationReason, string> = {
  casual_labour: 'Casual labour',
  local_transport: 'Local transport',
  site_fee: 'Site or community fee',
  loading: 'Loading / unloading',
  other: 'Other',
}

export const DECLARATION_STATUS_LABELS: Record<DeclarationStatus, string> = {
  submitted: 'Awaiting project lead',
  lead_approved: 'Awaiting finance',
  accepted: 'Accepted',
  rejected: 'Rejected',
}

// Labels for the UI
export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  clarification: 'Needs clarification',
  approved: 'Approved',
  rejected: 'Rejected',
  processing: 'Processing',
  paid: 'Paid',
  posted: 'Posted',
  cancelled: 'Cancelled',
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  bank_transfer: 'Bank transfer',
  check: 'Check',
  telebirr: 'Telebirr',
  petty_cash: 'Petty cash',
  other: 'Other',
}

export const DOCUMENT_KIND_LABELS: Record<DocumentKind, string> = {
  proforma: 'Proforma',
  invoice: 'Invoice',
  receipt: 'Receipt',
  grn: 'Goods Received Note',
  pra: 'Purchase Requisition',
  bpv: 'Bank Payment Voucher',
  bank_advice: 'Bank Advice',
  contract: 'Contract',
  bank_screenshot: 'Bank transfer screenshot',
  withholding_receipt: 'Withholding receipt',
  declaration: 'Payment declaration',
  other: 'Other',
}
