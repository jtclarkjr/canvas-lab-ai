-- Minimal schema for the disposable Supabase instance used by the canvas
-- performance test. Keep it aligned with database.types.ts when editor boot
-- adds a table or field. This migration is solely for the test stack.

create type public.canvas_visibility as enum ('private', 'public');
create type public.canvas_role as enum ('admin', 'editor', 'reader');
create type public.access_request_status as enum ('pending', 'approved', 'denied');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  display_name text,
  avatar_url text,
  avatar_color text,
  last_seen timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz not null default now()
);

create table public.canvases (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  visibility public.canvas_visibility not null default 'private',
  icon_path text
);

create table public.canvas_members (
  id uuid primary key default gen_random_uuid(),
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role public.canvas_role not null default 'reader',
  invited_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (canvas_id, user_id)
);

create table public.canvas_elements (
  id uuid primary key default gen_random_uuid(),
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  type text not null,
  data jsonb,
  x double precision not null,
  y double precision not null,
  z double precision,
  created_by uuid,
  updated_by uuid not null references auth.users(id) on delete cascade,
  updated_at timestamptz not null default now()
);

create table public.canvas_scenes (
  id uuid primary key default gen_random_uuid(),
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  type text not null default 'document',
  title text not null default '',
  x double precision not null default 0,
  y double precision not null default 0,
  width double precision not null default 320,
  height double precision not null default 200,
  rotation double precision not null default 0,
  settings jsonb not null default '{}'::jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.canvas_scene_documents (
  id uuid primary key default gen_random_uuid(),
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  scene_id uuid not null references public.canvas_scenes(id) on delete cascade,
  kind text not null default 'markdown',
  status text not null default 'draft' check (status in ('draft', 'saved')),
  title text not null default '',
  content jsonb not null default '{}'::jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The editor checks access requests and conference status on mount, and it
-- subscribes for chat updates before the chat panels are opened.
create table public.canvas_access_requests (
  id uuid primary key default gen_random_uuid(),
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  requester_id uuid not null references public.profiles(id) on delete cascade,
  status public.access_request_status not null default 'pending',
  requested_role public.canvas_role,
  resolved_by uuid references public.profiles(id) on delete set null,
  resolved_role public.canvas_role,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.canvas_chat_messages (
  id uuid primary key default gen_random_uuid(),
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 4000),
  metadata jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.canvas_scene_messages (
  id text primary key,
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  scene_id uuid not null references public.canvas_scenes(id) on delete cascade,
  document_id uuid references public.canvas_scene_documents(id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system')),
  parts jsonb not null default '[]'::jsonb,
  metadata jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- No calls take place in the fixture. Idle conference status only checks for
-- an open row, so these are the only columns it uses.
create table public.canvas_call_sessions (
  id uuid primary key default gen_random_uuid(),
  canvas_id uuid not null references public.canvases(id) on delete cascade,
  ended_at timestamptz
);

create index on public.canvases (created_by);
create index on public.canvas_members (user_id);
create index on public.canvas_elements (canvas_id, z, updated_at);
create index on public.canvas_scenes (canvas_id, created_at);
create index on public.canvas_scene_documents (canvas_id, updated_at desc);
create index on public.canvas_access_requests (canvas_id, status, created_at);
create unique index on public.canvas_call_sessions (canvas_id) where ended_at is null;

alter table public.profiles enable row level security;
alter table public.canvases enable row level security;

create policy ci_profile_self on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy ci_canvas_owner on public.canvases for select to authenticated
  using (created_by = (select auth.uid()));

revoke all on public.profiles, public.canvases from public, anon, authenticated;
grant select on public.profiles, public.canvases to authenticated;
grant select, insert, update, delete on public.profiles, public.canvases to service_role;

-- Standalone CI only exercises the private canvas owner path. Data for an
-- owned canvas is available to its owner for Realtime; writes use the server.
do $$
declare
  child_table text;
begin
  foreach child_table in array array[
    'canvas_members', 'canvas_elements', 'canvas_scenes',
    'canvas_scene_documents', 'canvas_access_requests', 'canvas_chat_messages',
    'canvas_scene_messages', 'canvas_call_sessions'
  ] loop
    execute format('alter table public.%I enable row level security', child_table);
    execute format('revoke all on public.%I from public, anon, authenticated', child_table);
    execute format('grant select on public.%I to authenticated', child_table);
    execute format('grant select, insert, update, delete on public.%I to service_role', child_table);
    execute format(
      'create policy ci_canvas_owner on public.%I for select to authenticated
       using (exists (select 1 from public.canvases where id = %I.canvas_id))',
      child_table, child_table
    );
  end loop;
end $$;

alter table public.canvas_members replica identity full;
alter publication supabase_realtime add table
  public.canvases, public.canvas_members, public.canvas_elements,
  public.canvas_scenes, public.canvas_scene_documents, public.canvas_access_requests,
  public.canvas_chat_messages, public.canvas_scene_messages, public.canvas_call_sessions;
