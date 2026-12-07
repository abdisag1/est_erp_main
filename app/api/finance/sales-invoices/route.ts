import { NextRequest, NextResponse } from 'next/server'
import { financeAdminClient } from '@/lib/finance-actions'
import { storageAdmin } from '@/lib/finance-storage'
import { createInvoice, INVOICE_SELECT, requireSalesUser, respond, signSalesDocuments } from '@/lib/finance-sales'
import type { SalesInvoice } from '@/types/sales'

// GET — sales invoices, newest first. ?customer_id= &status= filter.
export async function GET(request: NextRequest) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  let q = financeAdminClient().from('sales_invoices').select(INVOICE_SELECT)
    .order('invoice_date', { ascending: false }).order('invoice_number', { ascending: false }).limit(1000)
  const customer = request.nextUrl.searchParams.get('customer_id')
  if (customer) q = q.eq('customer_id', customer)
  const status = request.nextUrl.searchParams.get('status')
  if (status) q = q.in('status', status.split(','))
  const { data, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(await signSalesDocuments(storageAdmin(), (data ?? []) as unknown as SalesInvoice[]))
}

// POST — record an invoice issued on the fiscal machine / invoice pad.
export async function POST(request: NextRequest) {
  const auth = await requireSalesUser()
  if (auth instanceof NextResponse) return auth
  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  return respond(await createInvoice(body, auth.userId), 201)
}
