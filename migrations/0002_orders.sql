-- Stage 3, orders and schedule: a per-user session cutoff, orders, and their lines.
-- Creates only, with plain create: a name that is already taken fails the file, which rolls back.
-- Constraint and index names are the ones src/db/schema.ts gives drizzle.

create table session_cutoffs (
  user_id varchar(255) primary key
    constraint session_cutoffs_user_id_users_id_fk references users (id) on delete cascade,
  valid_after timestamp with time zone not null
);

create table orders (
  id varchar(255) primary key,
  number integer generated always as identity constraint orders_number_unique unique,
  source varchar(20) not null,
  customer_name text not null,
  customer_email text not null default '',
  delivery varchar(20) not null default 'shipping',
  address text not null default '',
  channel text not null default '',
  shipping_cents integer not null default 0,
  tax_cents integer not null default 0,
  placed_day date not null,
  paid_day date,
  paid_via varchar(20),
  due_day date,
  cancelled_at timestamp with time zone,
  project_id varchar(255) not null constraint orders_project_id_unique unique
    constraint orders_project_id_projects_id_fk references projects (id),
  legacy_sale_id varchar(255) constraint orders_legacy_sale_id_unique unique,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint orders_source_check check (source in ('manual', 'legacy', 'stripe', 'custom_link')),
  constraint orders_delivery_check check (delivery in ('shipping', 'local_delivery', 'pickup')),
  constraint orders_shipping_cents_check check (shipping_cents >= 0),
  constraint orders_tax_cents_check check (tax_cents >= 0),
  constraint orders_paid_via_check check (paid_via is null or paid_via in ('shopify', 'cash', 'transfer', 'stripe', 'other')),
  constraint orders_paid_due_check check ((paid_day is null) = (due_day is null))
);

create table order_items (
  id varchar(255) primary key,
  order_id varchar(255) not null
    constraint order_items_order_id_orders_id_fk references orders (id) on delete cascade,
  position integer not null default 0,
  title text not null,
  collection text not null default '',
  quantity integer not null default 1,
  unit_cents integer not null,
  from_stock boolean not null default false,
  state varchar(20) not null default 'to_build',
  task_id varchar(255) constraint order_items_task_id_unique unique
    constraint order_items_task_id_tasks_id_fk references tasks (id) on delete set null,
  legacy_sale_id varchar(255) constraint order_items_legacy_sale_id_unique unique,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint order_items_quantity_check check (quantity >= 1 and quantity <= 999),
  constraint order_items_unit_cents_check check (unit_cents >= 0 and unit_cents <= 999999999),
  constraint order_items_state_check check (state in ('to_build', 'building', 'ready', 'delivered'))
);

create index order_items_order_id_idx on order_items (order_id);
