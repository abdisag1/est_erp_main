import { NextRequest, NextResponse } from 'next/server'
import { requireSalesUser, respond, voidCollection } from '@/lib/finance-sales'

// PATCH — { action: 'void', reason }: releases its allocations (invoices reopen).
export async function PATCH(request: NextRequest, ctx: RouteContext<'/api/finance/collections/[id]'>) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await ctx.params
  const body = await request.json().catch(() => null)
  if (body?.action !== 'void') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  return respond(await voidCollection(id, body.reason))
}
