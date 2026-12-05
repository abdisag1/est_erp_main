import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'
import { actOnDeclaration, type DeclarationAction } from '@/lib/finance-declarations'

const ACTIONS: DeclarationAction[] = ['lead_approve', 'accept', 'reject']

// PATCH — lead_approve | accept | reject (rules in lib/finance-declarations).
export async function PATCH(request: NextRequest, ctx: RouteContext<'/api/finance/declarations/[id]'>) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: profile } = await supabase.from('profiles').select('role, status').eq('id', user.id).single()
  if (!profile || profile.status !== 'active') return NextResponse.json({ error: 'Account not active' }, { status: 403 })

  const { id } = await ctx.params
  const body = await request.json().catch(() => null)
  const action = body?.action as DeclarationAction
  if (!ACTIONS.includes(action)) {
    return NextResponse.json({ error: `action must be one of: ${ACTIONS.join(', ')}` }, { status: 400 })
  }

  const result = await actOnDeclaration({ id, actorId: user.id, actorRole: profile.role, action, reason: body?.reason ?? null })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data)
}
