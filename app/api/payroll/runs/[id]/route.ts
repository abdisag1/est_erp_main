import { NextResponse } from 'next/server'
import { requireSalesUser, respond } from '@/lib/finance-sales'
import { addMissingEmployees, finalizeRun, voidRun } from '@/lib/payroll'

// PATCH { action: 'finalize' | 'void' | 'add_missing', reason? }
export async function PATCH(req: Request, ctx: RouteContext<'/api/payroll/runs/[id]'>) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await ctx.params
  const body = await req.json().catch(() => ({}))
  switch (body?.action) {
    case 'finalize': return respond(await finalizeRun(id, auth.userId))
    case 'void': return respond(await voidRun(id, body?.reason ?? null, auth.userId))
    case 'add_missing': return respond(await addMissingEmployees(id))
    default: return NextResponse.json({ error: 'action must be finalize, void or add_missing' }, { status: 400 })
  }
}
