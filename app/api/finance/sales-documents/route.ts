import { NextRequest, NextResponse, after } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { addSalesDocument, fileSalesDocument, requireSalesUser, respond } from '@/lib/finance-sales'

// POST — attach a file uploaded via /api/finance/payment-requests/upload (request_id "sales")
// to an invoice or a collection: { invoice_id | collection_id, kind, path, name, mime_type }.
export async function POST(request: NextRequest) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  const result = await addSalesDocument({
    invoiceId: body.invoice_id ?? null,
    collectionId: body.collection_id ?? null,
    kind: body.kind,
    path: body.path,
    name: body.name,
    mime: body.mime_type,
  }, auth.userId)
  if (result.ok) {
    const id = result.data.id
    after(() => fileSalesDocument(financeAdminClient(), id))
  }
  return respond(result, 201)
}
