import { NextResponse } from 'next/server'
import { requireSalesUser } from '@/lib/finance-sales'
import { financeAdminClient } from '@/lib/finance-actions'
import { buildBankMonth } from '@/lib/finance-bank'

// GET ?month=YYYY-MM — balances and movements per account for the month.
export async function GET(req: Request) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const month = new URL(req.url).searchParams.get('month') ?? ''
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month)
  if (!m) return NextResponse.json({ error: 'month must look like 2026-12' }, { status: 400 })
  const r = await buildBankMonth(financeAdminClient(), Number(m[1]), Number(m[2]))
  return r.ok ? NextResponse.json(r.data) : NextResponse.json({ error: r.error }, { status: 400 })
}
