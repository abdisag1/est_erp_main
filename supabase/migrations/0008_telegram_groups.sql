-- ============================================================================
-- 0008 — Telegram group mode
-- ----------------------------------------------------------------------------
-- The company's Telegram group(s) the bot works in. An admin or finance
-- manager links a group by sending /linkgroup in it. In a linked group:
--   * photos / files posted with a PR reference in the caption are attached
--     to that payment request (and filed to Drive);
--   * the bot posts a short notice when a payment is paid, asking for the
--     receipt.
-- The bot ignores groups that are not linked. Approvals stay in private chats.
-- Safe to re-run.
-- ============================================================================

create table if not exists public.telegram_groups (
  chat_id    bigint primary key,
  title      text,
  linked_by  uuid references public.profiles(id) on delete set null,
  linked_at  timestamptz not null default now()
);

alter table public.telegram_groups enable row level security;

-- Finance roles can see which groups are linked; writes go through the bot
-- (service-role client) only.
drop policy if exists telegram_groups_select on public.telegram_groups;
create policy telegram_groups_select on public.telegram_groups
  for select to authenticated
  using (public.current_app_role() in ('finance', 'finance_manager', 'admin'));
