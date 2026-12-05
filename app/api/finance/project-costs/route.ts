import { createClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'

// GET — per-project spend: committed, paid, receipted, declared, missing receipts, VAT, withholding.
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data, error } = await supabase.from('project_costs').select('*').order('project_name')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}
