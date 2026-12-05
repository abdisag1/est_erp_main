import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'
import { addSupplierReceipt, FINANCE_ROLES } from '@/lib/finance-declarations'

// GET — supplier receipts recorded against a payment (RLS-scoped).
export async function GET(_request: NextRequest, ctx: RouteContext<'/api/finance/payment-requests/[id]/receipts'>) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await ctx.params
  const { data, error } = await supabase
    .from('supplier_receipts')
    .select('*')
    .eq('payment_request_id', id)
    .order('receipt_date', { ascending: true })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}

// POST — record a supplier receipt (requester or finance).
export async function POST(request: NextRequest, ctx: RouteContext<'/api/finance/payment-requests/[id]/receipts'>) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await ctx.params
  const [{ data: pr }, { data: profile }] = await Promise.all([
    supabase.from('payment_requests').select('id, requester_id').eq('id', id).single(),
    supabase.from('profiles').select('role').eq('id', user.id).single(),
  ])
  if (!pr) return NextResponse.json({ error: 'Payment request not found' }, { status: 404 })
  if (pr.requester_id !== user.id && !FINANCE_ROLES.includes(profile?.role ?? '')) {
    return NextResponse.json({ error: 'Only the requester or finance can add receipts' }, { status: 403 })
  }

  const body = await request.json().catch(() => null)
  const amountBeforeVat = Number(body?.amount_before_vat)
  const vatAmount = Number(body?.vat_amount ?? 0)
  if (!body?.supplier_name?.trim() || !body?.receipt_number?.trim() || !body?.receipt_date) {
    return NextResponse.json({ error: 'Supplier, receipt number and date are required' }, { status: 400 })
  }
  if (!Number.isFinite(amountBeforeVat) || amountBeforeVat < 0 || !Number.isFinite(vatAmount) || vatAmount < 0) {
    return NextResponse.json({ error: 'Amounts must be zero or more' }, { status: 400 })
  }

  const result = await addSupplierReceipt({
    requestId: id,
    actorId: user.id,
    supplierName: body.supplier_name,
    supplierTin: body.supplier_tin ?? null,
    receiptNumber: body.receipt_number,
    receiptDate: body.receipt_date,
    amountBeforeVat,
    vatAmount,
    documentId: body.document_id ?? null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data, { status: 201 })
}
