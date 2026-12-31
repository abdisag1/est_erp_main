import { NextResponse } from 'next/server'
import { requireSalesUser, respond } from '@/lib/finance-sales'
import { assignAccount } from '@/lib/finance-bank-actions'

// POST { kind: 'payment' | 'collection', id, bank_account_id | null }
export async function POST(req: Request) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const body = await req.json().catch(() => ({}))
  return respond(await assignAccount(body ?? {}))
}
