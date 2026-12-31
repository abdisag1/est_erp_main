'use client'

import { createContext, useContext, useEffect, useState, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import type { Notification } from '@/types'

interface NotificationCtx {
  notifications: Notification[]
  unreadCount: number
  markRead: (id: string) => Promise<void>
  markAllRead: () => Promise<void>
  loading: boolean
}

/** Newest first, no duplicates (a row can come from both the list and Realtime). */
function mergeById(a: Notification[], b: Notification[]): Notification[] {
  const seen = new Set<string>()
  return [...a, ...b]
    .filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)))
    .sort((x, y) => y.created_at.localeCompare(x.created_at))
}

const Ctx = createContext<NotificationCtx>({
  notifications: [],
  unreadCount: 0,
  markRead: async () => {},
  markAllRead: async () => {},
  loading: true,
})

export function NotificationProvider({
  userId,
  children,
}: {
  userId: string
  children: React.ReactNode
}) {
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [loading, setLoading] = useState(true)

  // Fetch + deadline check on mount
  useEffect(() => {
    if (!userId) return

    // Load the list straight away; the deadline check runs alongside it and
    // its new reminders arrive through the Realtime subscription below.
    async function load() {
      try {
        const res = await fetch('/api/notifications')
        if (res.ok) {
          const list = (await res.json()) as Notification[]
          // Keep anything Realtime delivered while the list was loading.
          setNotifications((prev) => mergeById(prev, list))
        }
      } finally {
        setLoading(false)
      }
    }
    load()
    fetch('/api/notifications/check-deadlines', { method: 'POST' }).catch(() => {})
  }, [userId])

  // Single Realtime subscription for the whole app
  useEffect(() => {
    if (!userId) return
    const supabase = createClient()
    const channel = supabase
      .channel(`notifications-provider:${userId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        (payload) => {
          setNotifications((prev) => mergeById([payload.new as Notification], prev))
        }
      )
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [userId])

  const markRead = useCallback(async (id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)))
    await fetch(`/api/notifications/${id}`, { method: 'PATCH' })
  }, [])

  const markAllRead = useCallback(async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })))
    await fetch('/api/notifications/read-all', { method: 'PATCH' })
  }, [])

  const unreadCount = notifications.filter((n) => !n.read).length

  return (
    <Ctx.Provider value={{ notifications, unreadCount, markRead, markAllRead, loading }}>
      {children}
    </Ctx.Provider>
  )
}

export const useNotifications = () => useContext(Ctx)
