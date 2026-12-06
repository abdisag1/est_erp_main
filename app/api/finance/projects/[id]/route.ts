import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { scheduleRegisterSync } from '@/lib/finance-sheets'

// PATCH — set a project's lead (approves its payment declarations) and budget.
// Admin (GM) and finance manager only.
export async function PATCH(request: NextRequest, ctx: RouteContext<'/api/finance/projects/[id]'>) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: profile } = await supabase.from('profiles').select('role, status').eq('id', user.id).single()
  if (!profile || profile.status !== 'active' || !['admin', 'finance_manager'].includes(profile.role)) {
    return NextResponse.json({ error: 'Only the GM or finance manager can change this' }, { status: 403 })
  }

  const { id } = await ctx.params
  const body = await request.json().catch(() => null)
  const patch: Record<string, unknown> = {}
  if (body && 'lead_id' in body) patch.lead_id = body.lead_id || null
  if (body && 'budget' in body) {
    const b = body.budget === '' || body.budget == null ? null : Number(body.budget)
    if (b !== null && (!Number.isFinite(b) || b < 0)) return NextResponse.json({ error: 'Budget must be zero or more' }, { status: 400 })
    patch.budget = b
  }
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })

  const { data, error } = await supabase.from('projects').update(patch).eq('id', id).select('id, name, lead_id, budget').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  scheduleRegisterSync(financeAdminClient()) // Projects tab: budget / lead
  return NextResponse.json(data)
}
