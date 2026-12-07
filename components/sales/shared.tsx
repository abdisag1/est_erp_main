'use client'

import { FileText, Upload, ExternalLink } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  INVOICE_STATUS_LABELS, SALES_DOCUMENT_LABELS,
  type InvoiceStatus, type SalesDocument, type SalesDocumentKind,
} from '@/types/sales'

export { formatMoney } from '@/components/finance/shared'

const INVOICE_STYLE: Record<InvoiceStatus, string> = {
  open: 'bg-amber-100 text-amber-700',
  partly_paid: 'bg-blue-100 text-blue-700',
  paid: 'bg-green-100 text-green-700',
  void: 'bg-slate-100 text-slate-400',
}

export function InvoiceStatusBadge({ status, overdue }: { status: InvoiceStatus; overdue?: number }) {
  if (overdue && overdue > 0) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700">
        Overdue {overdue}d
      </span>
    )
  }
  return (
    <span className={cn('inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium', INVOICE_STYLE[status])}>
      {INVOICE_STATUS_LABELS[status]}
    </span>
  )
}

export function todayISO(): string {
  // Addis Ababa is UTC+3 all year.
  return new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10)
}

/** Upload to the private bucket, then attach to an invoice or a collection. */
export async function uploadSalesDocument(
  file: File,
  target: { invoice_id?: string; collection_id?: string },
  kind: SalesDocumentKind,
): Promise<SalesDocument> {
  const fd = new FormData()
  fd.append('file', file)
  fd.append('request_id', 'sales')
  const up = await fetch('/api/finance/payment-requests/upload', { method: 'POST', body: fd })
  const u = await up.json().catch(() => ({}))
  if (!up.ok) throw new Error(u?.error ?? 'Upload failed')
  const res = await fetch('/api/finance/sales-documents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...target, kind, path: u.path, name: u.name, mime_type: u.mime_type }),
  })
  const d = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(d?.error ?? 'Could not attach the file')
  return d as SalesDocument
}

export function FilePicker({ file, onChange, hint }: { file: File | null; onChange: (f: File | null) => void; hint: string }) {
  return (
    <label className="flex items-center gap-2 px-3 py-2.5 border-2 border-dashed border-slate-200 rounded-lg cursor-pointer hover:border-blue-300 text-xs text-slate-500">
      {file ? <FileText className="w-4 h-4 text-blue-500" /> : <Upload className="w-4 h-4 text-slate-400" />}
      <span className="truncate">{file ? file.name : hint}</span>
      <input type="file" className="hidden" accept=".pdf,image/*"
        onChange={(e) => onChange(e.target.files?.[0] ?? null)} />
    </label>
  )
}

export function DocumentList({ docs }: { docs: SalesDocument[] | undefined }) {
  if (!docs?.length) return <p className="text-xs text-slate-400">No copies attached.</p>
  return (
    <ul className="space-y-1">
      {docs.map((d) => (
        <li key={d.id} className="flex items-center gap-2 text-xs">
          <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <a href={`/api/finance/sales-documents/${d.id}`} target="_blank" rel="noreferrer"
            className="text-blue-600 hover:underline truncate">
            {SALES_DOCUMENT_LABELS[d.kind]} · {d.file_name}
          </a>
          {d.drive_url && (
            <a href={d.drive_url} target="_blank" rel="noreferrer" className="text-slate-400 hover:text-slate-600" title="Open in Drive">
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </li>
      ))}
    </ul>
  )
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 text-sm py-1">
      <span className="text-slate-500">{label}</span>
      <span className="text-slate-900 text-right">{children}</span>
    </div>
  )
}
