import { createClient } from '@/lib/supabase/server'
import { getCurrentUser } from '@/lib/auth'
import { TaskBoard } from '@/components/tasks/TaskBoard'
import { Header } from '@/components/layout/Header'
import type { Task, Project, Milestone, Profile } from '@/types'

function isFkError(msg: string) {
  return msg.includes('relationship') || msg.includes('schema cache') || msg.includes('does not exist')
}

export default async function TasksPage() {
  const supabase = await createClient()
  const { user, profile: selfProfile } = await getCurrentUser()

  // All independent — fetch in parallel.
  const [fullTasks, { data: projectRows }, { data: milestoneRows }, { data: profiles }] = await Promise.all([
    supabase
      .from('tasks')
      .select(`
        *,
        assignee:profiles!tasks_assignee_id_fkey(id, name, role),
        project:projects!tasks_project_id_fkey(id, name, color),
        milestone:milestones!tasks_milestone_id_fkey(id, name)
      `)
      .order('position', { ascending: true })
      .order('created_at', { ascending: false }),
    supabase.from('projects').select('*').eq('status', 'active').order('name'),
    supabase.from('milestones').select('*').order('due_date', { ascending: true }),
    supabase.from('profiles').select('id, name, role').order('name'),
  ])

  // Tasks — full join first, fall back if FK columns not yet added
  let tasks: Task[] = []
  {
    const { data, error } = fullTasks
    if (!error) {
      tasks = (data as Task[]) ?? []
    } else if (isFkError(error.message)) {
      const { data: basic } = await supabase
        .from('tasks')
        .select('*, assignee:profiles!tasks_assignee_id_fkey(id, name, role)')
        .order('position', { ascending: true })
        .order('created_at', { ascending: false })
      tasks = (basic as Task[]) ?? []
    }
  }

  const projects = (projectRows as Project[]) ?? []
  const milestones = (milestoneRows as Milestone[]) ?? []

  return (
    <div>
      <Header
        title="Task Board"
        description="Manage projects, milestones, and tasks — filter by project, milestone, or assignee"
      />
      <TaskBoard
        initialTasks={tasks}
        projects={projects}
        milestones={milestones}
        profiles={(profiles as Profile[]) ?? []}
        currentUserId={user?.id ?? ''}
        isAdmin={selfProfile?.role === 'admin'}
      />
    </div>
  )
}
