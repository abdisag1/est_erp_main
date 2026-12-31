import { NextResponse } from 'next/server'
import { requireSalesUser, respond } from '@/lib/finance-sales'
import { saveBankAccount } from '@/lib/finance-bank-actions'

export async function POST(req: Request) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const body = await req.json().catch(() => ({}))
  return respond(await saveBankAccount(body ?? {}), 201)
}
