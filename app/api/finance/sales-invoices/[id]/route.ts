import { NextRequest, NextResponse } from 'next/server'
import { requireSalesUser, respond, voidInvoice } from '@/lib/finance-sales'

// PATCH — { action: 'void', reason }. Recorded invoices are not edited: void and re-record.
export async function PATCH(request: NextRequest, ctx: RouteContext<'/api/finance/sales-invoices/[id]'>) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await ctx.params
  const body = await request.json().catch(() => null)
  if (body?.action !== 'void') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  return respond(await voidInvoice(id, body.reason))
}
