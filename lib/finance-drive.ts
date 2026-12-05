/**
 * Files finance documents into the Finance shared Google Drive.
 *
 * Every upload lands in Supabase Storage first (so a slow or broken Drive never
 * blocks a request) and is marked drive_status = 'pending'. fileDocument()
 * copies it into the right Drive folder (PRD: Google Drive filing table),
 * inside a YYYY/MM subfolder, and records the Drive file id + link.
 * processPendingDriveFiles() retries anything pending or failed (cron).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { ensureFolder, isDriveConfigured, uploadFile } from '@/lib/google/drive'
import { PAYMENT_BUCKET } from '@/lib/finance-storage'

const MAX_ATTEMPTS = 5

/** document kind → drive_folders.kind */
const FOLDER_FOR_KIND: Record<string, string> = {
  invoice: 'ap_supplier_invoices',
  receipt: 'ap_supplier_invoices',
  proforma: 'ap_supplier_invoices',
  withholding_receipt: 'ap_supplier_invoices',
  pra: 'ap_purchase_orders',
  grn: 'ap_grn',
  bpv: 'cash_bank',
  bank_advice: 'cash_bank',
  bank_screenshot: 'cash_bank',
  contract: 'procurement_vendors',
  declaration: 'projects_operations',
  other: 'financial_management',
}

interface DocRow {
  id: string
  kind: string
  url: string
  file_name: string
  mime_type: string | null
  drive_attempts: number
  created_at: string
  payment_request: {
    reference: string | null
    project: { name: string } | null
    vendor: { name: string } | null
  } | null
}

function slug(s: string, max = 40): string {
  return s.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, max) || 'file'
}

function extOf(name: string): string {
  const m = name.match(/\.([a-zA-Z0-9]{1,6})$/)
  return m ? `.${m[1].toLowerCase()}` : ''
}

function guessMime(name: string): string {
  const ext = extOf(name)
  return ({
    '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.heic': 'image/heic', '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  } as Record<string, string>)[ext] ?? 'application/octet-stream'
}

async function folderIdFor(admin: SupabaseClient, kind: string): Promise<string | null> {
  const { data } = await admin.from('drive_folders').select('folder_id').eq('kind', kind).maybeSingle()
  return data?.folder_id ?? null
}

/** Resolve (and create if needed) the target folder: base / [project] / YYYY / MM. */
async function targetFolder(admin: SupabaseClient, doc: DocRow): Promise<string> {
  const project = doc.payment_request?.project?.name
  // Project spend lives with the project; everything else by document type.
  const baseKind = project && ['receipt', 'invoice', 'declaration', 'bank_screenshot'].includes(doc.kind)
    ? 'projects_operations'
    : FOLDER_FOR_KIND[doc.kind] ?? 'financial_management'

  let folder = await folderIdFor(admin, baseKind)
  if (!folder) throw new Error(`No Drive folder configured for "${baseKind}"`)

  if (baseKind === 'projects_operations' && project) {
    folder = (await ensureFolder(folder, project)).id
  }
  const d = new Date(doc.created_at)
  const yyyy = String(d.getUTCFullYear())
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  folder = (await ensureFolder(folder, yyyy)).id
  folder = (await ensureFolder(folder, mm)).id
  return folder
}

/** Copy one payment document to Drive. Never throws; records the outcome. */
export async function fileDocument(admin: SupabaseClient, documentId: string): Promise<void> {
  if (!isDriveConfigured()) {
    // Leave it pending: it will be filed once the service account is set up.
    return
  }

  const { data, error } = await admin
    .from('payment_documents')
    .select(`id, kind, url, file_name, mime_type, drive_attempts, created_at,
      payment_request:payment_requests(reference, project:projects(name), vendor:vendors(name))`)
    .eq('id', documentId)
    .single()
  if (error || !data) return
  const doc = data as unknown as DocRow

  try {
    const { data: blob, error: dlErr } = await admin.storage.from(PAYMENT_BUCKET).download(doc.url)
    if (dlErr || !blob) throw new Error(`Could not read the stored file: ${dlErr?.message ?? 'missing'}`)

    const folderId = await targetFolder(admin, doc)
    const ref = doc.payment_request?.reference ?? 'UNREF'
    const vendor = doc.payment_request?.vendor?.name
    const date = doc.created_at.slice(0, 10)
    const name = [ref, doc.kind, vendor ? slug(vendor) : null, date].filter(Boolean).join('_') + extOf(doc.file_name)

    const file = await uploadFile({
      folderId,
      name,
      mimeType: doc.mime_type || blob.type || guessMime(doc.file_name),
      data: Buffer.from(await blob.arrayBuffer()),
      description: `EverSpark ERP · ${ref} · original file: ${doc.file_name}`,
    })

    await admin.from('payment_documents').update({
      drive_status: 'filed',
      drive_file_id: file.id,
      drive_url: file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view`,
      drive_error: null,
      drive_attempts: doc.drive_attempts + 1,
    }).eq('id', doc.id)
  } catch (e) {
    await admin.from('payment_documents').update({
      drive_status: 'failed',
      drive_error: (e instanceof Error ? e.message : String(e)).slice(0, 500),
      drive_attempts: doc.drive_attempts + 1,
    }).eq('id', doc.id)
  }
}

/** Retry pending / failed filings (oldest first). Returns how many were tried. */
export async function processPendingDriveFiles(admin: SupabaseClient, limit = 20): Promise<number> {
  if (!isDriveConfigured()) return 0
  const { data } = await admin
    .from('payment_documents')
    .select('id')
    .in('drive_status', ['pending', 'failed'])
    .lt('drive_attempts', MAX_ATTEMPTS)
    .order('created_at', { ascending: true })
    .limit(limit)
  for (const row of data ?? []) {
    await fileDocument(admin, row.id)
  }
  return data?.length ?? 0
}
