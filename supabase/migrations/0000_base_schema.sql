-- ============================================================================
-- Base schema — Ever Spark Technologies ERP
--
-- The core tables (profiles, leads, tasks, leave …) were created by hand in the
-- original Supabase project and never captured as migrations. This file
-- reconstructs them from the application code so a fresh Supabase project can
-- be built from migrations alone. Run it before 0001_finance_phase1.sql.
--
-- Access model: every signed-in, ACTIVE user may read and write the shared
-- business tables; finer role checks (admin-only actions etc.) live in the API
-- routes. Profiles and notifications are tighter — see the RLS section.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- Profiles (1:1 with auth.users)
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id                     uuid primary key references auth.users(id) on delete cascade,
  name                   text not null default '',
  email                  text,
  role                   text not null default 'operations'
                           check (role in ('admin', 'finance_manager', 'finance', 'operations', 'sales_marketing')),
  status                 text not null default 'pending'
                           check (status in ('pending', 'active', 'disabled')),
  notify_task_assigned   boolean not null default true,
  notify_task_due        boolean not null default true,
  linkedin_access_token  text,
  linkedin_profile_id    text,
  created_at             timestamptz not null default now()
);

-- Helper: is the current user an active profile? (SECURITY DEFINER to avoid RLS recursion)
create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.profiles where id = auth.uid() and status = 'active')
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and status = 'active')
$$;

-- New auth user → profile. The very first user becomes an active admin so the
-- system can be bootstrapped; everyone after that waits on the pending page.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  is_first boolean;
begin
  select not exists (select 1 from public.profiles) into is_first;
  insert into public.profiles (id, name, email, role, status)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'name', ''), split_part(new.email, '@', 1)),
    new.email,
    case when is_first then 'admin' else 'operations' end,
    case when is_first then 'active' else 'pending' end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Non-admins may edit their own profile, but never their role or status.
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if new.role is distinct from old.role or new.status is distinct from old.status then
      raise exception 'Only an admin can change role or status' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_profile_privileges on public.profiles;
create trigger trg_protect_profile_privileges
  before update on public.profiles
  for each row execute function public.protect_profile_privileges();

-- ----------------------------------------------------------------------------
-- Sales funnel
-- ----------------------------------------------------------------------------
create table if not exists public.leads (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  organization   text,
  email          text,
  phone          text,
  source         text,
  funnel_status  text not null default 'lead'
                   check (funnel_status in ('lead', 'appointment', 'presentation', 'sale')),
  assigned_to    uuid,
  notes          text,
  position       integer not null default 0,
  created_by     uuid,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint leads_assigned_to_fkey foreign key (assigned_to) references public.profiles(id) on delete set null,
  constraint leads_created_by_fkey  foreign key (created_by)  references public.profiles(id) on delete set null
);

create table if not exists public.contact_logs (
  id                        uuid primary key default gen_random_uuid(),
  lead_id                   uuid not null references public.leads(id) on delete cascade,
  contacted_by              uuid,
  funnel_status             text not null,
  interaction_type          text not null default 'initial' check (interaction_type in ('initial', 'follow_up')),
  sequence_number           integer not null default 0,
  meeting_duration_minutes  integer,
  sentiment                 text check (sentiment in ('very_positive', 'positive', 'neutral', 'negative', 'very_negative')),
  notes                     text,
  contacted_at              timestamptz not null default now(),
  constraint contact_logs_contacted_by_fkey foreign key (contacted_by) references public.profiles(id) on delete set null
);
create index if not exists contact_logs_lead_idx on public.contact_logs(lead_id);

-- ----------------------------------------------------------------------------
-- Projects, milestones, tasks
-- ----------------------------------------------------------------------------
create table if not exists public.projects (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  description  text,
  color        text not null default '#3b82f6',
  status       text not null default 'active' check (status in ('active', 'completed', 'archived')),
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint projects_created_by_fkey foreign key (created_by) references public.profiles(id) on delete set null
);

create table if not exists public.milestones (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  name         text not null,
  description  text,
  due_date     date,
  status       text not null default 'pending' check (status in ('pending', 'completed')),
  created_by   uuid,
  created_at   timestamptz not null default now(),
  constraint milestones_created_by_fkey foreign key (created_by) references public.profiles(id) on delete set null
);
create index if not exists milestones_project_idx on public.milestones(project_id);

create table if not exists public.tasks (
  id              uuid primary key default gen_random_uuid(),
  title           text not null,
  description     text,
  assignee_id     uuid,
  priority        text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  start_date      date,
  due_date        date,
  status          text not null default 'todo' check (status in ('todo', 'in_progress', 'review', 'done')),
  position        integer not null default 0,
  project_id      uuid references public.projects(id) on delete set null,
  milestone_id    uuid references public.milestones(id) on delete set null,
  parent_task_id  uuid references public.tasks(id) on delete cascade,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint tasks_assignee_id_fkey foreign key (assignee_id) references public.profiles(id) on delete set null,
  constraint tasks_created_by_fkey  foreign key (created_by)  references public.profiles(id) on delete set null
);
create index if not exists tasks_project_idx  on public.tasks(project_id);
create index if not exists tasks_assignee_idx on public.tasks(assignee_id);

create table if not exists public.task_comments (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references public.tasks(id) on delete cascade,
  author_id   uuid not null,
  content     text not null,
  created_at  timestamptz not null default now(),
  constraint task_comments_author_id_fkey foreign key (author_id) references public.profiles(id) on delete cascade
);
create index if not exists task_comments_task_idx on public.task_comments(task_id);

-- ----------------------------------------------------------------------------
-- KPIs and recognition
-- ----------------------------------------------------------------------------
create table if not exists public.kpis (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null,
  metric_type   text not null,
  target_value  numeric not null default 0,
  actual_value  numeric not null default 0,
  week_start    date not null,
  end_date      date,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint kpis_user_id_fkey foreign key (user_id) references public.profiles(id) on delete cascade
);

create table if not exists public.employee_of_month (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  assigned_by  uuid,
  month        integer not null check (month between 1 and 12),
  year         integer not null,
  reason       text,
  created_at   timestamptz not null default now(),
  constraint employee_of_month_user_id_fkey     foreign key (user_id)     references public.profiles(id) on delete cascade,
  constraint employee_of_month_assigned_by_fkey foreign key (assigned_by) references public.profiles(id) on delete set null,
  unique (month, year)
);

-- ----------------------------------------------------------------------------
-- Social
-- ----------------------------------------------------------------------------
create table if not exists public.social_posts (
  id                 uuid primary key default gen_random_uuid(),
  title              text,
  content            text not null,
  image_url          text,
  image_caption      text,
  scheduled_time     timestamptz,
  scheduled_task_id  uuid references public.tasks(id) on delete set null,
  platform           text not null default 'linkedin',
  status             text not null default 'draft' check (status in ('draft', 'scheduled', 'published', 'failed')),
  author_id          uuid not null,
  linkedin_post_id   text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint social_posts_author_id_fkey foreign key (author_id) references public.profiles(id) on delete cascade
);

-- ----------------------------------------------------------------------------
-- Communication (SMS + email)
-- ----------------------------------------------------------------------------
create table if not exists public.sms_templates (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  content       text not null,
  funnel_stage  text,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now()
);

create table if not exists public.sms_logs (
  id               uuid primary key default gen_random_uuid(),
  recipient        text not null,
  message_content  text not null,
  status           text not null default 'pending' check (status in ('pending', 'sent', 'delivered', 'failed')),
  sent_by          uuid,
  sent_at          timestamptz not null default now(),
  constraint sms_logs_sent_by_fkey foreign key (sent_by) references public.profiles(id) on delete set null
);

create table if not exists public.email_templates (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  subject       text not null,
  body          text not null,
  funnel_stage  text,
  attachments   jsonb not null default '[]'::jsonb,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now()
);

create table if not exists public.email_logs (
  id               uuid primary key default gen_random_uuid(),
  recipient_email  text not null,
  recipient_name   text,
  subject          text not null,
  body             text not null,
  status           text not null default 'pending' check (status in ('pending', 'sent', 'delivered', 'failed')),
  lead_id          uuid references public.leads(id) on delete set null,
  funnel_stage     text,
  sent_by          uuid,
  sent_at          timestamptz not null default now(),
  constraint email_logs_sent_by_fkey foreign key (sent_by) references public.profiles(id) on delete set null
);

-- ----------------------------------------------------------------------------
-- Notifications
-- ----------------------------------------------------------------------------
create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  title       text not null,
  message     text not null,
  type        text not null default 'task_assigned',
  task_id     uuid references public.tasks(id) on delete cascade,
  read        boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications(user_id, read);

-- ----------------------------------------------------------------------------
-- Leave
-- ----------------------------------------------------------------------------
create table if not exists public.leave_requests (
  id               uuid primary key default gen_random_uuid(),
  employee_id      uuid not null,
  leave_type       text not null check (leave_type in ('annual', 'sick', 'emergency', 'maternity', 'paternity', 'unpaid')),
  start_date       date not null,
  end_date         date not null,
  days_requested   numeric not null check (days_requested > 0),
  reason           text,
  status           text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  approved_by      uuid,
  admin_note       text,
  attachment_url   text,
  attachment_name  text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint leave_requests_employee_id_fkey foreign key (employee_id) references public.profiles(id) on delete cascade,
  constraint leave_requests_approved_by_fkey foreign key (approved_by) references public.profiles(id) on delete set null
);
create index if not exists leave_requests_employee_idx on public.leave_requests(employee_id);

create table if not exists public.leave_balances (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.profiles(id) on delete cascade,
  year         integer not null,
  total_days   numeric not null default 20,
  days_taken   numeric not null default 0,
  created_at   timestamptz not null default now(),
  unique (employee_id, year)
);

-- ----------------------------------------------------------------------------
-- updated_at maintenance
-- ----------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['leads', 'projects', 'tasks', 'kpis', 'social_posts', 'leave_requests']
  loop
    execute format('drop trigger if exists trg_%I_touch on public.%I', t, t);
    execute format('create trigger trg_%I_touch before update on public.%I for each row execute function public.touch_updated_at()', t, t);
  end loop;
end $$;

-- ============================================================================
-- Row Level Security
-- ============================================================================
alter table public.profiles enable row level security;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_active_user());

drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles
  for update to authenticated
  using (id = auth.uid() or public.is_admin());

-- Shared business tables: any active user, full access.
do $$
declare t text;
begin
  foreach t in array array[
    'leads', 'contact_logs', 'projects', 'milestones', 'tasks', 'task_comments',
    'kpis', 'employee_of_month', 'social_posts', 'sms_templates', 'sms_logs',
    'email_templates', 'email_logs', 'leave_requests', 'leave_balances'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_active_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.is_active_user()) with check (public.is_active_user())',
      t || '_active_all', t);
  end loop;
end $$;

-- Notifications: read/update/delete your own; any active user may create one for someone else.
alter table public.notifications enable row level security;

drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select to authenticated using (user_id = auth.uid());

drop policy if exists notifications_insert on public.notifications;
create policy notifications_insert on public.notifications
  for insert to authenticated with check (public.is_active_user());

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications
  for update to authenticated using (user_id = auth.uid());

drop policy if exists notifications_delete on public.notifications;
create policy notifications_delete on public.notifications
  for delete to authenticated using (user_id = auth.uid());
