import { NextRequest, NextResponse } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { requireSalesUser } from '@/lib/finance-sales'
import { buildTaxReport, isValidPeriod } from '@/lib/finance-reports'

// GET ?from=YYYY-MM-DD&to=YYYY-MM-DD — VAT, withholding and income report (finance only).
export async function GET(request: NextRequest) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const period = { from: request.nextUrl.searchParams.get('from') ?? '', to: request.nextUrl.searchParams.get('to') ?? '' }
  if (!isValidPeriod(period)) {
    return NextResponse.json({ error: 'Give a valid period of at most one year (from ≤ to)' }, { status: 400 })
  }
  try {
    return NextResponse.json(await buildTaxReport(financeAdminClient(), period))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not build the report' }, { status: 500 })
  }
}
