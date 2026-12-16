-- Stage 5, Stripe: nullable columns on orders (a table the rebuild made) for an order's payment link, its open
-- Stripe session, what Stripe took and refunded, and a bank payment clearing; and stripe_events, one row per
-- Stripe event handled, so a repeated delivery does nothing.
-- Creates with plain create, and adds nullable columns only to orders: a name that is already taken fails the
-- file, which rolls back. No check constraint is added or changed. stripe_events.order_id has no foreign key: an
-- order may be deleted after its event. Constraint names are the ones src/db/schema.ts gives drizzle.

alter table orders
  add column pay_token varchar(64) constraint orders_pay_token_unique unique,
  add column stripe_session_id text,
  add column stripe_payment_intent_id text constraint orders_stripe_payment_intent_id_unique unique,
  add column stripe_paid_cents integer,
  add column stripe_paid_at timestamp with time zone,
  add column payment_pending_at timestamp with time zone,
  add column refunded_cents integer,
  add column share_token varchar(64) constraint orders_share_token_unique unique;

create table stripe_events (
  id varchar(255) primary key,
  type text not null,
  object_id text not null,
  order_id varchar(255),
  outcome varchar(40) not null,
  created_at timestamp with time zone not null default now()
);
