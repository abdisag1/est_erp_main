import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { countdownText, itemsFor, loadOpenItems, monthClock, runMonthEndReminders } from '@/lib/finance-month-end'

async function currentProfile() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data } = await supabase.from('profiles').select('id, role, status').eq('id', user.id).single()
  return data?.status === 'active' ? data : null
}

// GET — this month's countdown and the signed-in user's open items.
// Finance roles also get company-wide counts per kind.
export async function GET() {
  const me = await currentProfile()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const clock = monthClock()
  const items = await loadOpenItems(financeAdminClient(), clock)
  // Don't send other people's ids to the browser.
  const mine = itemsFor(items, me.id).map((i) => ({ ...i, assignees: undefined }))

  let team: Record<string, number> | null = null
  if (['finance', 'finance_manager', 'admin'].includes(me.role)) {
    team = {}
    for (const i of items) team[i.kind] = (team[i.kind] ?? 0) + 1
  }
  return NextResponse.json({ clock, countdown: countdownText(clock), mine, team })
}

// POST — send everyone's reminders now (GM / finance manager), e.g. before a deadline.
export async function POST() {
  const me = await currentProfile()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!['admin', 'finance_manager'].includes(me.role)) {
    return NextResponse.json({ error: 'Only the GM or finance manager can send reminders' }, { status: 403 })
  }
  const run = await runMonthEndReminders(financeAdminClient(), { force: true })
  return NextResponse.json(run)
}
