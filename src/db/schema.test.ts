import * as schema from './schema'
import { getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'

test('the schema still declares every table in the shared database', () => {
  const names = Object.values(schema).filter((v) => is(v, PgTable)).map((t) => getTableName(t as PgTable)).sort()
  expect(names).toEqual([
    'admin_migrations', 'calendar_events', 'calendar_types', 'catalog_collections', 'catalog_photos',
    'catalog_products', 'catalog_variants', 'categories', 'checkouts', 'collections', 'email_campaigns',
    'email_queue', 'email_sends', 'email_subscribers', 'email_templates', 'event_reminders', 'events',
    'expense_categories', 'expense_paid_by', 'expenses', 'labs_designs', 'labs_nests', 'labs_sender_runs',
    'labs_settings', 'labs_toolpath_gcode', 'labs_toolpaths', 'notes', 'order_emails', 'order_items', 'orders', 'owners',
    'products',
    'project_links', 'projects', 'quick_links', 'role_permissions', 'sale_channels', 'sale_subtasks', 'sales',
    'session_cutoffs', 'settings', 'shared_designs', 'shipments', 'stripe_events', 'subtasks', 'tasks', 'todos', 'users',
  ])
})
