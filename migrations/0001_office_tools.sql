-- Stage 2, the office tools: projects and their links, tasks, events, settings.
-- Creates only. Constraint and index names are the ones src/db/schema.ts gives drizzle.

create table if not exists projects (
  id varchar(255) primary key,
  name text not null,
  notes text not null default '',
  done_at timestamp with time zone,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now()
);

create table if not exists project_links (
  id varchar(255) primary key,
  project_id varchar(255) not null
    constraint project_links_project_id_projects_id_fk references projects (id) on delete cascade,
  label text not null,
  url text not null,
  position integer not null default 0,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now()
);

create table if not exists tasks (
  id varchar(255) primary key,
  title text not null,
  owner_id varchar(255)
    constraint tasks_owner_id_users_id_fk references users (id) on delete set null,
  due_day date,
  notes text not null default '',
  project_id varchar(255)
    constraint tasks_project_id_projects_id_fk references projects (id) on delete cascade,
  repeat varchar(20),
  repeat_anchor_day smallint,
  repeat_of_id varchar(255),
  completed_at timestamp with time zone,
  legacy_todo_id varchar(255) constraint tasks_legacy_todo_id_unique unique,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint tasks_repeat_check check (repeat is null or repeat in ('weekly', 'monthly', 'quarterly', 'yearly'))
);

create index if not exists tasks_completed_at_due_day_idx on tasks (completed_at, due_day);
create index if not exists tasks_project_id_idx on tasks (project_id);

create table if not exists events (
  id varchar(255) primary key,
  title text not null,
  start_day date not null,
  end_day date not null,
  start_time varchar(5),
  end_time varchar(5),
  location text not null default '',
  notes text not null default '',
  repeat varchar(20),
  repeat_until date,
  project_id varchar(255)
    constraint events_project_id_projects_id_fk references projects (id) on delete set null,
  legacy_event_id varchar(255) constraint events_legacy_event_id_unique unique,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint events_days_check check (end_day >= start_day),
  constraint events_times_check check ((start_time is null) = (end_time is null)),
  constraint events_repeat_check check (repeat is null or repeat in ('daily', 'weekly', 'monthly', 'yearly'))
);

create index if not exists events_start_day_idx on events (start_day);
create index if not exists events_project_id_idx on events (project_id);

create table if not exists settings (
  key varchar(100) primary key,
  value text not null,
  updated_at timestamp with time zone not null default now()
);
