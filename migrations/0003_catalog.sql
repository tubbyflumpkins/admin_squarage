-- Stage 4, products: the catalog's collections, products, variants and photos, and two nullable columns on
-- order_items (a table the rebuild made) that point a line at the product it was picked from.
-- Creates with plain create, and adds nullable columns only to order_items: a name that is already taken fails
-- the file, which rolls back. The old tables products and collections are not touched; these are catalog_*.
-- Constraint and index names are the ones src/db/schema.ts gives drizzle.

create table catalog_collections (
  id varchar(255) primary key,
  handle varchar(100) not null constraint catalog_collections_handle_unique unique,
  title varchar(100) not null,
  position integer not null default 0,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now()
);

create table catalog_products (
  id varchar(255) primary key,
  handle varchar(200) not null constraint catalog_products_handle_unique unique,
  title varchar(200) not null,
  description text not null default '',
  size_text text not null default '',
  product_type varchar(100) not null default '',
  tags jsonb not null default '[]',
  collection_id varchar(255)
    constraint catalog_products_collection_id_catalog_collections_id_fk references catalog_collections (id),
  option_names jsonb not null default '[]',
  design_id varchar(255),
  on_website boolean not null default false,
  position integer not null default 0,
  shopify_id varchar(255) constraint catalog_products_shopify_id_unique unique,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now()
);

create table catalog_variants (
  id varchar(255) primary key,
  product_id varchar(255) not null
    constraint catalog_variants_product_id_catalog_products_id_fk references catalog_products (id) on delete cascade,
  position integer not null default 0,
  option_values jsonb not null default '[]',
  price_cents integer not null,
  weight_lb integer,
  for_sale boolean not null default true,
  shopify_id varchar(255) constraint catalog_variants_shopify_id_unique unique,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint catalog_variants_price_cents_check check (price_cents >= 0 and price_cents <= 999999999),
  constraint catalog_variants_weight_lb_check check (weight_lb is null or weight_lb >= 0)
);

create index catalog_variants_product_id_idx on catalog_variants (product_id);

create table catalog_photos (
  id varchar(255) primary key,
  product_id varchar(255) not null
    constraint catalog_photos_product_id_catalog_products_id_fk references catalog_products (id) on delete cascade,
  position integer not null default 0,
  url text not null,
  pathname text not null,
  alt text not null default '',
  width integer not null,
  height integer not null,
  content_type varchar(100) not null,
  bytes integer not null,
  is_dimensions boolean not null default false,
  variant_id varchar(255)
    constraint catalog_photos_variant_id_catalog_variants_id_fk references catalog_variants (id) on delete set null,
  shopify_id varchar(255) constraint catalog_photos_shopify_id_unique unique,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint catalog_photos_width_check check (width > 0),
  constraint catalog_photos_height_check check (height > 0),
  constraint catalog_photos_bytes_check check (bytes >= 0)
);

create index catalog_photos_product_id_idx on catalog_photos (product_id);

alter table order_items
  add column product_id varchar(255)
    constraint order_items_product_id_catalog_products_id_fk references catalog_products (id) on delete set null,
  add column variant_id varchar(255)
    constraint order_items_variant_id_catalog_variants_id_fk references catalog_variants (id) on delete set null;
