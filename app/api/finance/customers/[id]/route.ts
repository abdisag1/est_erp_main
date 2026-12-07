import { NextRequest, NextResponse } from 'next/server'
import { requireSalesUser, respond, saveCustomer } from '@/lib/finance-sales'

// PATCH — edit a customer.
export async function PATCH(request: NextRequest, ctx: RouteContext<'/api/finance/customers/[id]'>) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await ctx.params
  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  return respond(await saveCustomer(body, auth.userId, id))
}
