import { createClient } from '@/lib/supabase/server'
import { getFile, isDriveConfigured, readServiceAccount } from '@/lib/google/drive'
import { NextResponse } from 'next/server'

// GET — admin-only check that the service account can see the Finance Drive root.
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: self } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (self?.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  if (!isDriveConfigured()) {
    return NextResponse.json({
      configured: false,
      ok: false,
      error: 'GOOGLE_SERVICE_ACCOUNT_JSON is not set in the deployment',
    })
  }

  let serviceAccount: string | undefined
  try {
    serviceAccount = readServiceAccount()?.client_email
    const { data: root } = await supabase
      .from('drive_folders')
      .select('folder_id')
      .eq('kind', 'root')
      .single()
    if (!root?.folder_id) {
      return NextResponse.json({ configured: true, ok: false, serviceAccount, error: 'No root folder in drive_folders' })
    }
    const folder = await getFile(root.folder_id)
    return NextResponse.json({ configured: true, ok: true, serviceAccount, folderName: folder.name })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const hint = message.includes('404')
      ? 'the service account cannot see the Finance folder — add it to the shared drive as Content Manager'
      : message
    return NextResponse.json({ configured: true, ok: false, serviceAccount, error: hint })
  }
}
