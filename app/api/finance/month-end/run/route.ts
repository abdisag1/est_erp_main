import { NextRequest, NextResponse } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { runMonthEndReminders } from '@/lib/finance-month-end'

// GET — Vercel Cron, daily 04:00 UTC (07:00 Addis Ababa). Sends month-end
// reminders on reminder days only (1st, 10th, 20th and the last 5 days),
// at most once per day. Vercel sends `Authorization: Bearer <CRON_SECRET>`.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const run = await runMonthEndReminders(financeAdminClient())
  return NextResponse.json(run)
}
