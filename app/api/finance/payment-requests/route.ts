import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'
import { createPaymentRequest, PR_SELECT } from '@/lib/finance-actions'
import { tripLength } from '@/types/payroll'

// GET — list payment requests. RLS scopes the rows: a requester sees their own,
// finance/admin see all.
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data, error } = await supabase
    .from('payment_requests')
    .select(PR_SELECT)
    .order('created_at', { ascending: false })

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}

// POST — create a new (submitted) payment request via the shared action module.
const CATEGORIES = ['purchase', 'per_diem', 'accommodation', 'payroll', 'other']
const DEFAULT_ACCOUNT: Record<string, string> = { per_diem: '600003001', accommodation: '600004001' }

/** Keep only the known trip fields (migration 0012). */
function tripDetails(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== 'object') return null
  const d = v as Record<string, unknown>
  const str = (x: unknown) => (typeof x === 'string' ? x.trim().slice(0, 200) : '')
  const len = tripLength(str(d.from), str(d.to))
  if (!str(d.traveller) || !str(d.destination) || !len) return null
  const num = (x: unknown) => (Number(x) > 0 ? Math.round(Number(x) * 100) / 100 : null)
  return {
    traveller: str(d.traveller), destination: str(d.destination), from: str(d.from), to: str(d.to),
    days: len.days, nights: len.nights, per_diem_rate: num(d.per_diem_rate), accommodation_rate: num(d.accommodation_rate),
  }
}

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })

  const amount = Number(body.amount)
  if (!amount || amount <= 0) {
    return NextResponse.json({ error: 'Amount must be greater than zero' }, { status: 400 })
  }
  const vatAmount = body.vat_amount == null || body.vat_amount === '' ? 0 : Number(body.vat_amount)
  if (!Number.isFinite(vatAmount) || vatAmount < 0 || vatAmount >= amount) {
    return NextResponse.json({ error: 'VAT must be zero or more and less than the amount' }, { status: 400 })
  }
  const supplyType = body.supply_type === 'goods' || body.supply_type === 'service' ? body.supply_type : null
  if (!body.purpose?.trim()) {
    return NextResponse.json({ error: 'Purpose is required' }, { status: 400 })
  }

  const category = CATEGORIES.includes(body.category) ? body.category : 'purchase'
  if (category === 'payroll') {
    return NextResponse.json({ error: 'Salaries are paid from the Payroll page.' }, { status: 400 })
  }
  const details = (category === 'per_diem' || category === 'accommodation') ? tripDetails(body.details) : null
  if ((category === 'per_diem' || category === 'accommodation') && body.details && !details) {
    return NextResponse.json({ error: 'Trip details need a traveller, destination and valid dates' }, { status: 400 })
  }

  try {
    const pr = await createPaymentRequest({
      requesterId: user.id,
      amount,
      currency: body.currency || 'ETB',
      purpose: body.purpose,
      vendorId: body.vendor_id ?? null,
      projectId: body.project_id ?? null,
      costCenterId: body.cost_center_id ?? null,
      coaCode: body.coa_code || DEFAULT_ACCOUNT[category] || null,
      paymentMethod: body.payment_method ?? null,
      isProjectRelated: body.is_project_related ?? !!body.project_id,
      sourceChannel: 'web',
      category,
      supplyType,
      vatAmount,
      details,
    })
    return NextResponse.json(pr, { status: 201 })
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Failed to create payment request'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
