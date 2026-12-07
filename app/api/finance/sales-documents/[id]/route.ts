import { NextRequest, NextResponse } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { PAYMENT_BUCKET } from '@/lib/finance-storage'
import { requireSalesUser } from '@/lib/finance-sales'

// GET — open a stored copy (redirects to a short-lived signed URL).
export async function GET(_request: NextRequest, ctx: RouteContext<'/api/finance/sales-documents/[id]'>) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await ctx.params
  const admin = financeAdminClient()
  const { data: doc } = await admin.from('sales_documents').select('url').eq('id', id).maybeSingle()
  if (!doc) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data } = await admin.storage.from(PAYMENT_BUCKET).createSignedUrl(doc.url, 300)
  if (!data?.signedUrl) return NextResponse.json({ error: 'Could not open the file' }, { status: 500 })
  return NextResponse.redirect(data.signedUrl)
}
