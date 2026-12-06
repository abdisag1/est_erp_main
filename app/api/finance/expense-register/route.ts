import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { FINANCE_ROLES } from '@/lib/finance-declarations'
import { addisYearMonth, syncExpenseRegister } from '@/lib/finance-sheets'
import { isDriveConfigured } from '@/lib/google/drive'

async function financeUser() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const { data: profile } = await supabase.from('profiles').select('role, status').eq('id', user.id).single()
  if (!profile || profile.status !== 'active' || !FINANCE_ROLES.includes(profile.role)) {
    return { error: NextResponse.json({ error: 'Finance only' }, { status: 403 }) }
  }
  return { supabase }
}

// GET — where the expense register lives (one spreadsheet per year) and when it last synced.
export async function GET() {
  const auth = await financeUser()
  if ('error' in auth) return auth.error
  const { data, error } = await auth.supabase
    .from('expense_registers').select('year, url, last_synced_at, last_error').order('year', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ configured: isDriveConfigured(), currentYear: addisYearMonth().year, registers: data ?? [] })
}

// POST { month?: "YYYY-MM" } — rebuild that month's tab (default: this month) and the Projects tab now.
export async function POST(request: NextRequest) {
  const auth = await financeUser()
  if ('error' in auth) return auth.error
  if (!isDriveConfigured()) {
    return NextResponse.json({ error: 'Google Drive is not configured (GOOGLE_SERVICE_ACCOUNT_JSON)' }, { status: 400 })
  }

  const body = await request.json().catch(() => ({}))
  let ym = addisYearMonth()
  if (body?.month) {
    const m = String(body.month).match(/^(\d{4})-(\d{2})$/)
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) {
      return NextResponse.json({ error: 'month must look like 2026-12' }, { status: 400 })
    }
    ym = { year: Number(m[1]), month: Number(m[2]) }
  }

  const [result] = await syncExpenseRegister(financeAdminClient(), [ym])
  if (!result.ok) return NextResponse.json({ error: result.error ?? result.skipped ?? 'Sync failed', url: result.url }, { status: 502 })
  return NextResponse.json(result)
}
