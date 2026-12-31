import { NextResponse } from 'next/server'
import { requireSalesUser, respond } from '@/lib/finance-sales'
import { saveEmployee } from '@/lib/payroll'

export async function POST(req: Request) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const body = await req.json().catch(() => ({}))
  return respond(await saveEmployee(body ?? {}, auth.userId), 201)
}
