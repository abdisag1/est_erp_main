import { NextRequest, NextResponse } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { processPendingDriveFiles } from '@/lib/finance-drive'

// GET — Vercel Cron: file any documents still waiting for Google Drive.
// Vercel sends `Authorization: Bearer <CRON_SECRET>` when CRON_SECRET is set.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const tried = await processPendingDriveFiles(financeAdminClient(), 50)
  return NextResponse.json({ tried })
}
