import { createClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'

export async function POST() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const today = new Date().toISOString().split('T')[0]
  const todayStart = `${today}T00:00:00.000Z`

  // Fetch tasks that are due today or overdue, assigned to current user, not done
  const { data: tasks } = await supabase
    .from('tasks')
    .select('id, title, due_date')
    .eq('assignee_id', user.id)
    .lte('due_date', today)
    .neq('status', 'done')

  if (!tasks?.length) return NextResponse.json({ created: 0 })

  // One lookup for today's existing reminders, then one bulk insert
  // (was one or two queries per task).
  const { data: existing } = await supabase
    .from('notifications')
    .select('task_id')
    .eq('user_id', user.id)
    .in('task_id', tasks.map((t) => t.id))
    .in('type', ['task_due', 'task_overdue'])
    .gte('created_at', todayStart)
  const done = new Set((existing ?? []).map((n) => n.task_id))

  const rows = tasks.filter((t) => !done.has(t.id)).map((task) => {
    const isOverdue = task.due_date < today
    return {
      user_id: user.id,
      title: isOverdue ? 'Task overdue' : 'Task due today',
      message: isOverdue
        ? `"${task.title}" is overdue — it was due on ${task.due_date}`
        : `"${task.title}" is due today`,
      type: isOverdue ? 'task_overdue' : 'task_due',
      task_id: task.id,
    }
  })
  if (rows.length) await supabase.from('notifications').insert(rows)
  const created = rows.length

  return NextResponse.json({ created })
}
