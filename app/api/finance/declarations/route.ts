import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'
import { createDeclaration, DECLARATION_REASONS, DECLARATION_SELECT, signEvidence } from '@/lib/finance-declarations'
import { storageAdmin } from '@/lib/finance-storage'
import type { DeclarationReason, PaymentDeclaration } from '@/types/finance'

// GET — declarations the caller can see (RLS: own, project lead, line manager, finance).
export async function GET(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let query = supabase.from('payment_declarations').select(DECLARATION_SELECT)
    .order('created_at', { ascending: false }).limit(500)
  const status = request.nextUrl.searchParams.get('status')
  if (status) query = query.eq('status', status)
  const projectId = request.nextUrl.searchParams.get('project_id')
  if (projectId) query = query.eq('project_id', projectId)

  const { data, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(await signEvidence(storageAdmin(), (data ?? []) as unknown as PaymentDeclaration[]))
}

// POST — declare a payment made without a receipt (max ETB 3,000, enforced in the DB).
export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })

  const amount = Number(body.amount)
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: 'Amount must be greater than zero' }, { status: 400 })
  }
  if (!body.payee_name?.trim()) return NextResponse.json({ error: 'Who was paid is required' }, { status: 400 })
  if (!body.reason?.trim()) return NextResponse.json({ error: 'Reason is required' }, { status: 400 })
  if (!body.payment_date) return NextResponse.json({ error: 'Payment date is required' }, { status: 400 })
  if (!DECLARATION_REASONS.includes(body.reason_category)) {
    return NextResponse.json({ error: `reason_category must be one of: ${DECLARATION_REASONS.join(', ')}` }, { status: 400 })
  }
  if (body.payment_request_id) {
    // Caller must be able to see the payment it belongs to.
    const { data: pr } = await supabase.from('payment_requests').select('id').eq('id', body.payment_request_id).maybeSingle()
    if (!pr) return NextResponse.json({ error: 'Payment request not found' }, { status: 404 })
  }

  const result = await createDeclaration({
    declaredBy: user.id,
    paymentRequestId: body.payment_request_id || null,
    projectId: body.project_id || null,
    paymentDate: body.payment_date,
    amount,
    payeeName: body.payee_name,
    payeePhone: body.payee_phone ?? null,
    place: body.place ?? null,
    reasonCategory: body.reason_category as DeclarationReason,
    reason: body.reason,
    evidencePath: body.evidence_path ?? null,
    evidenceName: body.evidence_name ?? null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data, { status: 201 })
}
