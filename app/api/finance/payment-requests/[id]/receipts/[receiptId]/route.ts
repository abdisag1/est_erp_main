import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'
import { deleteSupplierReceipt, updateSupplierReceipt } from '@/lib/finance-declarations'

type Ctx = RouteContext<'/api/finance/payment-requests/[id]/receipts/[receiptId]'>

async function actor() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data: profile } = await supabase.from('profiles').select('role, status').eq('id', user.id).single()
  if (!profile || profile.status !== 'active') return null
  return { id: user.id, role: profile.role as string }
}

function num(v: unknown): number | undefined {
  if (v === undefined) return undefined
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : NaN
}

// PATCH — correct a receipt (rules and audit in lib/finance-declarations).
export async function PATCH(request: NextRequest, ctx: Ctx) {
  const me = await actor()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { receiptId } = await ctx.params
  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })

  const amountBeforeVat = num(body.amount_before_vat)
  const vatAmount = num(body.vat_amount)
  if (Number.isNaN(amountBeforeVat) || Number.isNaN(vatAmount)) {
    return NextResponse.json({ error: 'Amounts must be zero or more' }, { status: 400 })
  }

  const result = await updateSupplierReceipt({
    receiptId,
    actorId: me.id,
    actorRole: me.role,
    supplierName: body.supplier_name,
    supplierTin: body.supplier_tin,
    receiptNumber: body.receipt_number,
    receiptDate: body.receipt_date,
    amountBeforeVat,
    vatAmount,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data)
}

// DELETE — remove a receipt recorded by mistake.
export async function DELETE(_request: NextRequest, ctx: Ctx) {
  const me = await actor()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { receiptId } = await ctx.params
  const result = await deleteSupplierReceipt(receiptId, me.id, me.role)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
