-- Discount codes on the website's own checkout: a welcome code is now a Stripe promotion code, made per subscriber
-- under one coupon. Stripe's paid event names the promotion code only by its id, so the id is kept beside the code:
-- the paid webhook then finds the code's text without asking Stripe. One nullable column on email_subscribers and
-- one unique index over the rows that hold it. Additive only: add column if not exists. Nothing is dropped, renamed,
-- retyped or rewritten, no existing default or check is touched, and no row is written.
-- A row with no id: a Shopify code, a PENDING one, or a subscriber with no code. Rows mailed before this file are
-- filled by scripts/import-welcome-codes.ts (a dry run unless --apply), never here.
-- orders.discount_cents and orders.discount_code (migration 0005) hold the discount of an order: nothing new there.
alter table email_subscribers
  add column if not exists stripe_promotion_code_id varchar(255);
create unique index if not exists email_subscribers_stripe_promotion_code_id_unique
  on email_subscribers (stripe_promotion_code_id) where stripe_promotion_code_id is not null;
