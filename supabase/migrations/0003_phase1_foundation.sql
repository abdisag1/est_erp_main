-- ============================================================================
-- Phase 1 — Foundation
--
-- * Line managers: who approves a person's claims and advances (PRD: Users,
--   roles and permissions). The finance_manager role itself is created in
--   0000_base_schema.sql.
-- * drive_folders: maps each document kind to a folder in the shared Finance
--   Google Drive. Admins can repoint a folder without a deploy.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Line managers
-- ----------------------------------------------------------------------------
alter table public.profiles add column if not exists is_line_manager boolean not null default false;
alter table public.profiles add column if not exists line_manager_id uuid;

do $$ begin
  alter table public.profiles
    add constraint profiles_line_manager_id_fkey
    foreign key (line_manager_id) references public.profiles(id) on delete set null;
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.profiles
    add constraint profiles_line_manager_not_self check (line_manager_id is null or line_manager_id <> id);
exception when duplicate_object then null; end $$;

create index if not exists profiles_line_manager_idx on public.profiles(line_manager_id);

-- Only admins may change who manages whom (extends the role/status guard).
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if new.role is distinct from old.role
       or new.status is distinct from old.status
       or new.line_manager_id is distinct from old.line_manager_id
       or new.is_line_manager is distinct from old.is_line_manager then
      raise exception 'Only an admin can change role, status or line manager'
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- Finance Google Drive folder map
-- ----------------------------------------------------------------------------
create table if not exists public.drive_folders (
  kind        text primary key,
  label       text not null,
  folder_id   text not null,
  updated_by  uuid references public.profiles(id) on delete set null,
  updated_at  timestamptz not null default now()
);

alter table public.drive_folders enable row level security;

drop policy if exists drive_folders_select on public.drive_folders;
create policy drive_folders_select on public.drive_folders
  for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));

drop policy if exists drive_folders_write on public.drive_folders;
create policy drive_folders_write on public.drive_folders
  for all to authenticated
  using (public.current_app_role() = 'admin')
  with check (public.current_app_role() = 'admin');

-- Folder IDs of the existing Finance shared drive (see PRD: Google Drive filing).
insert into public.drive_folders (kind, label, folder_id) values
  ('root',                  'Finance Drive (root)',                                   '1X1WS8rWwO9rKGvAJZQliWMLJuADwPPQ-'),
  ('financial_management',  '01 – Financial Management',                              '1_wTi21R6zx7FW-L6tLZr7JC4x06wCJn5'),
  ('cash_bank',             '01.2 – Cash & Bank',                                     '1qfi0l1gC9X0FM-y6OlkQRw4Yk-vqxj02'),
  ('accounts_receivable',   '01.3 – Accounts Receivable (AR)',                        '13gRPgBXZRs2ZcNlWyajmNWpGqwqSblNu'),
  ('ap_supplier_invoices',  '01.4 – AP / Supplier Invoices',                          '1Y0gXAJn77u54Zl4FqGDyWc8yPFIxE5VW'),
  ('ap_purchase_orders',    '01.4 – AP / Purchase Orders (PO)',                       '1tNOcErYZHZX-AHLyCP1TZLEh444CL0UP'),
  ('ap_grn',                '01.4 – AP / Goods Receiving Notes (GRN)',                '1q0RjkT9xZ9I3WvT_BTNLF4daBjxohYro'),
  ('ap_three_way_match',    '01.4 – AP / 3-Way Match Records',                        '12YCfqAXc6WpNUfuj9jsV4P7ruIEF1bcI'),
  ('budgeting_reporting',   '02 – Budgeting & Reporting',                             '1s8TmsxR_0uAoel3eVAmYD-tEv3MB2Meb'),
  ('payroll_hr',            '03 – Payroll & HR',                                      '1GGWEYA2sezd-S5U-a9FdQ9iDM1CPrZNb'),
  ('projects_operations',   '04 – Projects & Operations',                             '1_Zbo67_5gQy88NSlWJ2Bv-z_XmdqY4kM'),
  ('procurement_vendors',   '05 – Procurement & Vendor Management',                   '10DVkvfHDz1GL5aI0bPSbZj3ktcWm051c'),
  ('compliance_legal',      '06 – Compliance & Legal',                                '1Z81f_GPjtXP5V_dZaf96NoBs0G6ouISh')
on conflict (kind) do nothing;
