import { NextResponse } from 'next/server'
import { requireSalesUser, respond } from '@/lib/finance-sales'
import { saveClosing } from '@/lib/finance-bank-actions'

// PUT — save (or, with a blank balance, clear) a month's statement figures.
export async function PUT(req: Request) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const body = await req.json().catch(() => ({}))
  return respond(await saveClosing(body ?? {}, auth.userId))
}
