-- Reading canvases from the membership policy would recurse through RLS.
drop policy ci_canvas_owner on public.canvas_members;
create policy ci_own_membership on public.canvas_members for select to authenticated
  using (user_id = (select auth.uid()));

create policy ci_member_elements on public.canvas_elements for select to authenticated
  using (canvas_id in (select canvas_id from public.canvas_members));
create policy ci_member_chat on public.canvas_chat_messages for select to authenticated
  using (canvas_id in (select canvas_id from public.canvas_members));

create table public.canvas_history (
  id uuid primary key default gen_random_uuid(),
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  action text not null,
  element_id uuid not null,
  element_type text not null,
  command_type text,
  actor_id uuid references public.profiles(id),
  actor_name text not null,
  actor_email text,
  actor_image text,
  metadata jsonb,
  created_at timestamptz not null default now()
);

create table public.canvas_assistant_threads (
  id uuid primary key default gen_random_uuid(),
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  title text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.canvas_history enable row level security;
alter table public.canvas_assistant_threads enable row level security;
revoke all on public.canvas_history, public.canvas_assistant_threads from public, anon, authenticated;
grant select, insert on public.canvas_history to service_role;
grant select on public.canvas_assistant_threads to service_role;
