import { NextResponse } from 'next/server'
import { requireSalesUser, respond } from '@/lib/finance-sales'
import { removeLine, updateLine } from '@/lib/payroll'

export async function PATCH(req: Request, ctx: RouteContext<'/api/payroll/lines/[id]'>) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await ctx.params
  const body = await req.json().catch(() => ({}))
  return respond(await updateLine(id, body ?? {}))
}

export async function DELETE(_req: Request, ctx: RouteContext<'/api/payroll/lines/[id]'>) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await ctx.params
  return respond(await removeLine(id))
}
