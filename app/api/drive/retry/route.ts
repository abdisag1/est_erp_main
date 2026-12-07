import { NextRequest, NextResponse } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { processPendingDriveFiles } from '@/lib/finance-drive'
import { processPendingSalesDriveFiles } from '@/lib/finance-sales'
import { addisYearMonth, syncExpenseRegister, type YearMonth } from '@/lib/finance-sheets'

// GET — Vercel Cron (daily): file any documents still waiting for Google Drive,
// then rebuild the expense register for this month (and last month during the
// first ten days, while late receipts are still coming in).
// Vercel sends `Authorization: Bearer <CRON_SECRET>` when CRON_SECRET is set.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = financeAdminClient()
  const tried = await processPendingDriveFiles(admin, 50) + await processPendingSalesDriveFiles(admin, 50)

  const now = addisYearMonth()
  const months: YearMonth[] = [now]
  const addisDay = new Date(Date.now() + 3 * 60 * 60 * 1000).getUTCDate()
  if (addisDay <= 10) months.unshift(now.month === 1 ? { year: now.year - 1, month: 12 } : { year: now.year, month: now.month - 1 })
  const register = await syncExpenseRegister(admin, months)

  return NextResponse.json({ tried, register })
}
