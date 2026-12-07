import { NextRequest, NextResponse } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { requireSalesUser, respond, saveCustomer } from '@/lib/finance-sales'

// GET — customers (finance only).
export async function GET() {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const { data, error } = await financeAdminClient().from('customers').select('*').order('name')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}

// POST — add a customer.
export async function POST(request: NextRequest) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  return respond(await saveCustomer(body, auth.userId), 201)
}
