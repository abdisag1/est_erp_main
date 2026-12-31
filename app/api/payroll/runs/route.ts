import { NextResponse } from 'next/server'
import { requireSalesUser, respond } from '@/lib/finance-sales'
import { createRun } from '@/lib/payroll'

// POST { year, month } — start a payroll with every active employee.
export async function POST(req: Request) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const body = await req.json().catch(() => ({}))
  return respond(await createRun(body ?? {}, auth.userId), 201)
}
