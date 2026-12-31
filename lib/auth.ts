import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'

export interface CurrentProfile {
  id: string
  name: string | null
  role: string
  status: string
}

/**
 * The signed-in user and their profile, looked up ONCE per request.
 * React's cache() shares the result between the dashboard layout and the
 * page (and any other server component in the same render), so a page view
 * makes one Supabase Auth call and one profile query instead of one each.
 */
export const getCurrentUser = cache(async () => {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { user: null, profile: null } as const
  const { data } = await supabase
    .from('profiles')
    .select('id, name, role, status')
    .eq('id', user.id)
    .maybeSingle()
  return { user, profile: (data as CurrentProfile | null) } as const
})
