import { NextRequest, NextResponse } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { storageAdmin } from '@/lib/finance-storage'
import { COLLECTION_SELECT, createCollection, requireSalesUser, respond, signSalesDocuments } from '@/lib/finance-sales'
import type { Collection } from '@/types/sales'

// GET — collections, newest first. ?customer_id= filter.
export async function GET(request: NextRequest) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  let q = financeAdminClient().from('collections').select(COLLECTION_SELECT)
    .order('received_date', { ascending: false }).order('created_at', { ascending: false }).limit(1000)
  const customer = request.nextUrl.searchParams.get('customer_id')
  if (customer) q = q.eq('customer_id', customer)
  const { data, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(await signSalesDocuments(storageAdmin(), (data ?? []) as unknown as Collection[]))
}

// POST — record money received. Without `allocations`, it settles the oldest open invoices first.
export async function POST(request: NextRequest) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  return respond(await createCollection(body, auth.userId), 201)
}
