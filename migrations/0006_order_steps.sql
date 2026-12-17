-- Orders redesign: one saved step per order (placed, in production, built, shipped or ready for pickup, delivered
-- or picked up), and the day each step was reached. Two nullable columns on orders, a table this app made.
-- Additive only: add column if not exists. Nothing is dropped, renamed, retyped or rewritten, and no existing
-- default or check is touched. The check on the added column is created only when the column is.
-- A null step is `placed`: an order made before this file, or by a payment, starts there with nothing written.
-- step_days is an object of step name to 'YYYY-MM-DD' (the studio's day); a step with no known day has no key.
-- Existing rows are filled by scripts/backfill-order-steps.ts (a dry run unless --apply), never here.
alter table orders
  add column if not exists step varchar(20) constraint orders_step_check check (step is null or step in ('placed', 'in_production', 'built', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up')),
  add column if not exists step_days jsonb;
