import { NextResponse } from 'next/server'
import { requireSalesUser, respond } from '@/lib/finance-sales'
import { saveBankAccount } from '@/lib/finance-bank-actions'

export async function PATCH(req: Request, ctx: RouteContext<'/api/finance/bank/accounts/[id]'>) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await ctx.params
  const body = await req.json().catch(() => ({}))
  return respond(await saveBankAccount(body ?? {}, id))
}
