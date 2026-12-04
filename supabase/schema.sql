-- ============================================================================
-- Personal Task Manager Schema (Single-User + Supabase Auth + RLS)
-- Run this in Supabase Dashboard -> SQL Editor
-- ============================================================================

create extension if not exists "pgcrypto";

do $$ begin
  create type public.task_status as enum ('todo', 'active', 'in_progress', 'completed');
exception when duplicate_object then null;
end $$;

do $$ begin
  create type public.task_priority as enum ('low', 'medium', 'high', 'urgent');
exception when duplicate_object then null;
end $$;

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(trim(title)) > 0),
  description text,
  status task_status not null default 'todo',
  priority task_priority not null default 'medium',
  category text not null default 'General',
  duration_minutes integer not null default 25
    constraint tasks_duration_minutes_positive check (duration_minutes > 0),
  due_date date,
  is_pinned boolean not null default false,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.tasks
  alter column due_date type date using due_date::date;

alter table public.tasks
  add column if not exists duration_minutes integer not null default 25;

do $$ begin
  alter table public.tasks
    add constraint tasks_duration_minutes_positive
    check (duration_minutes > 0);
exception when duplicate_object then null;
end $$;

create table if not exists public.focus_time_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete set null,
  category text not null default 'General',
  started_at timestamptz not null default now(),
  planned_end_at timestamptz not null,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  constraint focus_time_entries_planned_end_after_start
    check (planned_end_at > started_at),
  constraint focus_time_entries_end_after_start
    check (ended_at is null or ended_at >= started_at)
);

create index if not exists idx_tasks_user_status on public.tasks(user_id, status);
create index if not exists idx_tasks_user_due_date on public.tasks(user_id, due_date);
create index if not exists idx_focus_time_entries_user_planned_end
  on public.focus_time_entries(user_id, planned_end_at);
create index if not exists idx_focus_time_entries_user_task_ended
  on public.focus_time_entries(user_id, task_id)
  where ended_at is not null;

update public.focus_time_entries
set ended_at = least(now(), planned_end_at)
where task_id is null
  and ended_at is null;

with ranked_open_entries as (
  select
    id,
    row_number() over (
      partition by user_id
      order by started_at desc, id desc
    ) as row_number
  from public.focus_time_entries
  where ended_at is null
)
update public.focus_time_entries as entries
set ended_at = least(now(), entries.planned_end_at)
from ranked_open_entries
where entries.id = ranked_open_entries.id
  and ranked_open_entries.row_number > 1;

create unique index if not exists idx_focus_time_entries_one_open_per_user
  on public.focus_time_entries(user_id)
  where ended_at is null;

create or replace function public.handle_task_timestamps()
returns trigger as $$
begin
  new.updated_at = now();
  if new.status = 'completed' and (old is null or old.status <> 'completed') then
    new.completed_at = now();
  elsif new.status <> 'completed' then
    new.completed_at = null;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_tasks_timestamps on public.tasks;
create trigger trg_tasks_timestamps
before insert or update on public.tasks
for each row execute function public.handle_task_timestamps();

alter table public.tasks enable row level security;
alter table public.focus_time_entries enable row level security;

grant usage on schema public to authenticated;
grant usage on type public.task_status, public.task_priority to authenticated;
grant select, insert, update, delete on table public.tasks to authenticated;
grant select, insert, update on table public.focus_time_entries to authenticated;

drop policy if exists "Owner can view own tasks" on public.tasks;
create policy "Owner can view own tasks"
  on public.tasks for select
  using (auth.uid() = user_id);

drop policy if exists "Owner can insert own tasks" on public.tasks;
create policy "Owner can insert own tasks"
  on public.tasks for insert
  with check (auth.uid() = user_id);

drop policy if exists "Owner can update own tasks" on public.tasks;
create policy "Owner can update own tasks"
  on public.tasks for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Owner can delete own tasks" on public.tasks;
create policy "Owner can delete own tasks"
  on public.tasks for delete
  using (auth.uid() = user_id);

drop policy if exists "Owner can view own focus entries" on public.focus_time_entries;
create policy "Owner can view own focus entries"
  on public.focus_time_entries for select
  using (auth.uid() = user_id);

drop policy if exists "Owner can insert own focus entries" on public.focus_time_entries;
create policy "Owner can insert own focus entries"
  on public.focus_time_entries for insert
  with check (
    auth.uid() = user_id
    and task_id is not null
    and exists (
      select 1
      from public.tasks as tasks
      where tasks.id = focus_time_entries.task_id
        and tasks.user_id = auth.uid()
        and tasks.status = 'in_progress'
    )
  );

drop policy if exists "Owner can update own focus entries" on public.focus_time_entries;
create policy "Owner can update own focus entries"
  on public.focus_time_entries for update
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and task_id is not null
    and exists (
      select 1
      from public.tasks as tasks
      where tasks.id = focus_time_entries.task_id
        and tasks.user_id = auth.uid()
    )
  );

create or replace function public.start_task_sprint(p_task_id uuid)
returns table (
  segment_id uuid,
  started_at timestamptz,
  planned_end_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  task_record public.tasks%rowtype;
  sprint_record public.focus_time_entries%rowtype;
begin
  select *
  into task_record
  from public.tasks as tasks
  where tasks.id = p_task_id
    and tasks.user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Task not found or inaccessible.' using errcode = 'P0002';
  end if;

  if task_record.status <> 'todo' then
    raise exception 'This task has already been started.' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.focus_time_entries as entries
    where entries.user_id = auth.uid()
      and entries.ended_at is null
  ) then
    raise exception 'A focus sprint is already running.' using errcode = 'P0001';
  end if;

  update public.tasks as tasks
  set status = 'in_progress'
  where tasks.id = task_record.id;

  begin
    insert into public.focus_time_entries (
      user_id,
      task_id,
      category,
      planned_end_at
    )
    values (
      auth.uid(),
      task_record.id,
      task_record.category,
      now() + task_record.duration_minutes * interval '1 minute'
    )
    returning * into sprint_record;
  exception when unique_violation then
    raise exception 'A focus sprint is already running.' using errcode = 'P0001';
  end;

  return query
  select sprint_record.id, sprint_record.started_at, sprint_record.planned_end_at;
end;
$$;

create or replace function public.pause_task_sprint(p_segment_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  sprint_record public.focus_time_entries%rowtype;
begin
  select *
  into sprint_record
  from public.focus_time_entries as entries
  where entries.id = p_segment_id
    and entries.user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Focus sprint not found or inaccessible.' using errcode = 'P0002';
  end if;

  if sprint_record.ended_at is null then
    update public.focus_time_entries as entries
    set ended_at = now()
    where entries.id = sprint_record.id;
  end if;

  if sprint_record.task_id is not null then
    update public.tasks as tasks
    set status = 'active'
    where tasks.id = sprint_record.task_id
      and tasks.user_id = auth.uid()
      and tasks.status = 'in_progress';
  end if;
end;
$$;

drop function if exists public.resume_task_sprint(uuid, bigint);

create or replace function public.resume_task_sprint(
  p_task_id uuid
)
returns table (
  segment_id uuid,
  started_at timestamptz,
  planned_end_at timestamptz,
  remaining_seconds bigint
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  task_record public.tasks%rowtype;
  sprint_record public.focus_time_entries%rowtype;
  focused_seconds bigint;
begin
  select *
  into task_record
  from public.tasks as tasks
  where tasks.id = p_task_id
    and tasks.user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Task not found or inaccessible.' using errcode = 'P0002';
  end if;

  if task_record.status not in ('active', 'in_progress') then
    raise exception 'This task is not available to resume.' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.focus_time_entries as entries
    where entries.user_id = auth.uid()
      and entries.ended_at is null
  ) then
    raise exception 'A focus sprint is already running.' using errcode = 'P0001';
  end if;

  select floor(
    coalesce(
      sum(
        extract(
          epoch from (
            least(entries.ended_at, entries.planned_end_at) - entries.started_at
          )
        )
      ),
      0
    )
  )::bigint
  into focused_seconds
  from public.focus_time_entries as entries
  where entries.task_id = task_record.id
    and entries.user_id = auth.uid()
    and entries.ended_at is not null;

  remaining_seconds := task_record.duration_minutes::bigint * 60 - focused_seconds;
  if remaining_seconds <= 0 then
    raise exception 'This task has no sprint time remaining. Complete it or increase its estimate.'
      using errcode = 'P0001';
  end if;

  update public.tasks as tasks
  set status = 'in_progress'
  where tasks.id = task_record.id;

  begin
    insert into public.focus_time_entries (
      user_id,
      task_id,
      category,
      planned_end_at
    )
    values (
      auth.uid(),
      task_record.id,
      task_record.category,
      now() + remaining_seconds::double precision * interval '1 second'
    )
    returning * into sprint_record;
  exception when unique_violation then
    raise exception 'A focus sprint is already running.' using errcode = 'P0001';
  end;

  return query
  select
    sprint_record.id,
    sprint_record.started_at,
    sprint_record.planned_end_at,
    remaining_seconds;
end;
$$;

create or replace function public.extend_task_sprint(
  p_task_id uuid,
  p_additional_minutes integer
)
returns table (
  segment_id uuid,
  started_at timestamptz,
  planned_end_at timestamptz,
  remaining_seconds bigint,
  duration_minutes integer
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  task_record public.tasks%rowtype;
begin
  if p_additional_minutes < 1 or p_additional_minutes > 1440 then
    raise exception 'Sprint extension must be between 1 and 1440 minutes.'
      using errcode = '22023';
  end if;

  select *
  into task_record
  from public.tasks as tasks
  where tasks.id = p_task_id
    and tasks.user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Task not found or inaccessible.' using errcode = 'P0002';
  end if;

  if task_record.status <> 'active' then
    raise exception 'Pause the task sprint before extending its estimate.'
      using errcode = 'P0001';
  end if;

  if task_record.duration_minutes > 2147483647 - p_additional_minutes then
    raise exception 'The task estimate is too large to extend.'
      using errcode = '22003';
  end if;

  update public.tasks as tasks
  set duration_minutes = tasks.duration_minutes + p_additional_minutes
  where tasks.id = task_record.id
  returning * into task_record;

  return query
  select
    sprint.segment_id,
    sprint.started_at,
    sprint.planned_end_at,
    sprint.remaining_seconds,
    task_record.duration_minutes
  from public.resume_task_sprint(p_task_id) as sprint;
end;
$$;

create or replace function public.get_task_focus_progress()
returns table (task_id uuid, focused_seconds bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    entries.task_id,
    floor(
      coalesce(
        sum(
          extract(
            epoch from (
              least(entries.ended_at, entries.planned_end_at) - entries.started_at
            )
          )
        ),
        0
      )
    )::bigint
  from public.focus_time_entries as entries
  where entries.task_id is not null
    and entries.ended_at is not null
  group by entries.task_id;
$$;

revoke all on function public.start_task_sprint(uuid) from public, anon;
grant execute on function public.start_task_sprint(uuid) to authenticated;

revoke all on function public.pause_task_sprint(uuid) from public, anon;
grant execute on function public.pause_task_sprint(uuid) to authenticated;

revoke all on function public.resume_task_sprint(uuid) from public, anon;
grant execute on function public.resume_task_sprint(uuid) to authenticated;

revoke all on function public.extend_task_sprint(uuid, integer) from public, anon;
grant execute on function public.extend_task_sprint(uuid, integer) to authenticated;

revoke all on function public.get_task_focus_progress() from public, anon;
grant execute on function public.get_task_focus_progress() to authenticated;

-- PostgreSQL requires a newly added enum value to commit before it is used.
alter type public.task_status add value if not exists 'active' before 'in_progress';

notify pgrst, 'reload schema';
