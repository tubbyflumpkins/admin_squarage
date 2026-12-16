-- Storefront (the public website moves off Shopify and reads and sells through admin): checkouts, shipments and
-- order_emails (new tables); nullable or defaulted columns on orders, catalog_products, catalog_variants and
-- catalog_photos; and one nullable column on labs' shared_designs (labs writes it, admin only reads it).
-- Additive only: create table if not exists, add column if not exists, create index if not exists. Nothing is
-- dropped, renamed, retyped or rewritten, and no existing default or check is touched. A constraint on an added
-- column is created only when the column is (a column that already exists keeps what it has).
-- Constraint and index names are the ones src/db/schema.ts gives drizzle. Ids varchar(255), tokens varchar(64),
-- cents integer, times timestamptz, enumerations varchar(20) with a named check.
-- checkouts.order_id and project_id have no foreign key (the rows do not exist until payment), and neither has
-- orders.checkout_id; shared_designs.ships_like_variant_id has none either (a labs table, a variant may go).

-- One row per website checkout: the frozen lines, the contact, the address and offers, the one open Stripe session.
create table if not exists checkouts (
  id varchar(255) primary key,
  kind varchar(20) not null,
  status varchar(20) not null default 'open',
  order_id varchar(255) constraint checkouts_order_id_unique unique,
  project_id varchar(255),
  status_token varchar(64) constraint checkouts_status_token_unique unique,
  stripe_session_id text constraint checkouts_stripe_session_id_unique unique,
  stripe_payment_intent_id text,
  share_token varchar(64),
  share_option integer,
  share_fingerprint text,
  lines jsonb not null default '[]',
  subtotal_cents integer not null default 0,
  customer_name text,
  customer_email text,
  customer_phone text,
  delivery varchar(20) not null default 'ship',
  ship_to jsonb,
  offers jsonb,
  expires_at timestamp with time zone not null,
  completed_at timestamp with time zone,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint checkouts_kind_check check (kind in ('cart', 'link')),
  constraint checkouts_status_check check (status in ('open', 'completed', 'expired')),
  constraint checkouts_delivery_check check (delivery in ('ship', 'pickup')),
  constraint checkouts_subtotal_cents_check check (subtotal_cents >= 0)
);

create index if not exists checkouts_share_token_idx on checkouts (share_token);

-- A parcel's label and tracking, bought in admin or pasted by hand. status has no check: carriers' words vary.
create table if not exists shipments (
  id varchar(255) primary key,
  order_id varchar(255) not null
    constraint shipments_order_id_orders_id_fk references orders (id) on delete cascade,
  carrier text,
  service text,
  tracking_number text,
  tracking_url text,
  label_url text,
  shippo_transaction_id text constraint shipments_shippo_transaction_id_unique unique,
  cost_cents integer,
  status varchar(20) not null,
  shipped_at timestamp with time zone,
  delivered_at timestamp with time zone,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint shipments_cost_cents_check check (cost_cents is null or cost_cents >= 0)
);

create index if not exists shipments_order_id_idx on shipments (order_id);

-- One row per email the storefront sends: the order's confirmation, and a shipped notice per shipment.
create table if not exists order_emails (
  id varchar(255) primary key,
  order_id varchar(255) not null
    constraint order_emails_order_id_orders_id_fk references orders (id) on delete cascade,
  shipment_id varchar(255)
    constraint order_emails_shipment_id_shipments_id_fk references shipments (id) on delete cascade,
  kind varchar(20) not null,
  to_email text not null,
  status varchar(20) not null default 'queued',
  resend_id text,
  error text,
  created_at timestamp with time zone not null default now(),
  sent_at timestamp with time zone,
  constraint order_emails_kind_check check (kind in ('confirmation', 'shipped')),
  constraint order_emails_status_check check (status in ('queued', 'sent', 'failed'))
);

create index if not exists order_emails_order_id_idx on order_emails (order_id);
create unique index if not exists order_emails_order_kind_unique on order_emails (order_id, kind) where shipment_id is null;
create unique index if not exists order_emails_shipment_kind_unique on order_emails (shipment_id, kind) where shipment_id is not null;

alter table orders
  add column if not exists status_token varchar(64) constraint orders_status_token_unique unique,
  add column if not exists checkout_id varchar(255) constraint orders_checkout_id_unique unique,
  add column if not exists share_option integer,
  add column if not exists customer_phone text,
  add column if not exists ship_to jsonb,
  add column if not exists shipping_service text,
  add column if not exists discount_cents integer not null default 0 constraint orders_discount_cents_check check (discount_cents >= 0),
  add column if not exists discount_code text;

-- null = not set (a product with neither parcels nor freight cannot be priced)
alter table catalog_products add column if not exists shipping jsonb;
alter table catalog_variants add column if not exists shipping jsonb;

-- the option values a photo shows, filled from the imported file names and each photo's linked variant
alter table catalog_photos add column if not exists option_values jsonb not null default '[]';

-- labs' table: the one nullable column, written by labs; admin never writes this table
alter table shared_designs add column if not exists ships_like_variant_id varchar(255);
