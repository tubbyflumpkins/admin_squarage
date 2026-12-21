import { pgTable, text, varchar, timestamp, boolean, integer, jsonb, index, real, primaryKey, customType, date, smallint, check, uniqueIndex } from 'drizzle-orm/pg-core'
import { relations, sql } from 'drizzle-orm'

export interface CollectionColor {
  value: string
  name: string
}

// Users table
export const users = pgTable('users', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  password: varchar('password', { length: 255 }).notNull(), // bcrypt hashed
  role: varchar('role', { length: 50 }).notNull().default('user'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Categories table
export const categories = pgTable('categories', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  color: varchar('color', { length: 7 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Owners table
export const owners = pgTable('owners', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  color: varchar('color', { length: 7 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Todos table
export const todos = pgTable('todos', {
  id: varchar('id', { length: 255 }).primaryKey(),
  title: text('title').notNull(),
  category: varchar('category', { length: 255 }).notNull(),
  owner: varchar('owner', { length: 255 }).notNull(),
  userId: varchar('user_id', { length: 255 }).references(() => users.id, { onDelete: 'cascade' }), // Link to user who created it
  priority: varchar('priority', { length: 10 }).notNull(),
  status: varchar('status', { length: 20 }).notNull(),
  dueDate: timestamp('due_date'),
  completed: boolean('completed').default(false).notNull(),
  notes: text('notes'),
  createdAt: timestamp('created_at').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
})

// Subtasks table
export const subtasks = pgTable('subtasks', {
  id: varchar('id', { length: 255 }).primaryKey(),
  todoId: varchar('todo_id', { length: 255 }).notNull().references(() => todos.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  completed: boolean('completed').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Expense categories table
export const expenseCategories = pgTable('expense_categories', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  color: varchar('color', { length: 7 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Expense paid-by table
export const expensePaidBy = pgTable('expense_paid_by', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  color: varchar('color', { length: 7 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Expenses table
export const expenses = pgTable('expenses', {
  id: varchar('id', { length: 255 }).primaryKey(),
  paidBy: varchar('paid_by', { length: 255 }).notNull(),
  name: text('name').notNull(),
  vendor: text('vendor').notNull().default(''),
  costCents: integer('cost_cents').notNull(),
  date: timestamp('date'),
  category: varchar('category', { length: 255 }).notNull(),
  createdAt: timestamp('created_at').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
})


// Collections table
export const collections = pgTable('collections', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  color: varchar('color', { length: 7 }).notNull(), // Default hex color
  availableColors: jsonb('available_colors').$type<CollectionColor[]>().default([]).notNull(), // Available colors for this collection
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Products table
export const products = pgTable('products', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  revenue: integer('revenue').notNull(), // Store in cents to avoid decimal issues
  collectionId: varchar('collection_id', { length: 255 }).notNull().references(() => collections.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Sales channel options table
export const saleChannels = pgTable('sale_channels', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Sales table
export const sales = pgTable('sales', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: text('name').notNull(), // Customer/order name (renamed from 'order')
  productId: varchar('product_id', { length: 255 }).references(() => products.id, { onDelete: 'set null' }),
  revenue: integer('revenue'), // Custom revenue for this sale (in cents, can override product default)
  selectedColor: varchar('selected_color', { length: 7 }), // Selected color from collection's available colors
  placementDate: timestamp('placement_date').notNull(),
  deliveryMethod: varchar('delivery_method', { length: 20 }).notNull(), // 'shipping' or 'local'
  channelId: varchar('channel_id', { length: 255 }).references(() => saleChannels.id, { onDelete: 'set null' }),
  status: varchar('status', { length: 20 }).notNull(), // 'not_started', 'in_progress', 'fulfilled', 'dead'
  notes: text('notes'),
  createdAt: timestamp('created_at').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
})

// Sale subtasks table
export const saleSubtasks = pgTable('sale_subtasks', {
  id: varchar('id', { length: 255 }).primaryKey(),
  saleId: varchar('sale_id', { length: 255 }).notNull().references(() => sales.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  completed: boolean('completed').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})


// Calendar Types table
export const calendarTypes = pgTable('calendar_types', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  color: varchar('color', { length: 7 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Calendar Events table
export const calendarEvents = pgTable('calendar_events', {
  id: varchar('id', { length: 255 }).primaryKey(),
  title: text('title').notNull(),
  description: text('description'),
  location: text('location'),
  calendarTypeId: varchar('calendar_type_id', { length: 255 }).references(() => calendarTypes.id, { onDelete: 'set null' }),
  startTime: timestamp('start_time').notNull(),
  endTime: timestamp('end_time').notNull(),
  allDay: boolean('all_day').default(false).notNull(),
  recurringPattern: varchar('recurring_pattern', { length: 50 }), // 'none', 'daily', 'weekly', 'monthly', 'yearly'
  recurringEndDate: timestamp('recurring_end_date'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
})

// Event Reminders table
export const eventReminders = pgTable('event_reminders', {
  id: varchar('id', { length: 255 }).primaryKey(),
  eventId: varchar('event_id', { length: 255 }).notNull().references(() => calendarEvents.id, { onDelete: 'cascade' }),
  minutesBefore: integer('minutes_before').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})


// Quick Links table
export const quickLinks = pgTable('quick_links', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  url: text('url').notNull(),
  faviconUrl: text('favicon_url'),
  orderIndex: integer('order_index').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
})

// Email Subscribers table
export const emailSubscribers = pgTable('email_subscribers', {
  id: varchar('id', { length: 255 }).primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  source: varchar('source', { length: 50 }).default('popup').notNull(),
  discountCode: varchar('discount_code', { length: 50 }),
  // The Stripe promotion code behind discount_code (migration 0007), or null: a Shopify code, PENDING, or none.
  // A paid checkout's event names the code only by this id: the webhook finds the text by it, before its batch
  // (liveCodeWebhook, src/store/paidWebhook.ts)
  stripePromotionCodeId: varchar('stripe_promotion_code_id', { length: 255 }),
  consentMarketing: boolean('consent_marketing').default(false).notNull(),
  consentTimestamp: timestamp('consent_timestamp'),
  ipAddress: varchar('ip_address', { length: 45 }), // Support IPv4 and IPv6
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('email_subscribers_stripe_promotion_code_id_unique').on(table.stripePromotionCodeId).where(sql`${table.stripePromotionCodeId} is not null`),
])

// Role Permissions table
export const rolePermissions = pgTable('role_permissions', {
  id: varchar('id', { length: 255 }).primaryKey(),
  role: varchar('role', { length: 50 }).notNull(),
  permission: varchar('permission', { length: 50 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// ============= RELATIONS DEFINITIONS (must come after all table definitions) =============

// User relations
export const usersRelations = relations(users, ({ many }) => ({
  todos: many(todos),
}))

// Todo relations
export const todosRelations = relations(todos, ({ many, one }) => ({
  subtasks: many(subtasks),
  user: one(users, {
    fields: [todos.userId],
    references: [users.id],
  }),
}))

export const subtasksRelations = relations(subtasks, ({ one }) => ({
  todo: one(todos, {
    fields: [subtasks.todoId],
    references: [todos.id],
  }),
}))

// Collection relations
export const collectionsRelations = relations(collections, ({ many }) => ({
  products: many(products),
}))

export const productsRelations = relations(products, ({ one, many }) => ({
  collection: one(collections, {
    fields: [products.collectionId],
    references: [collections.id],
  }),
  sales: many(sales),
}))

export const saleChannelsRelations = relations(saleChannels, ({ many }) => ({
  sales: many(sales),
}))

// Sales relations
export const salesRelations = relations(sales, ({ one, many }) => ({
  product: one(products, {
    fields: [sales.productId],
    references: [products.id],
  }),
  channel: one(saleChannels, {
    fields: [sales.channelId],
    references: [saleChannels.id],
  }),
  subtasks: many(saleSubtasks),
}))

export const saleSubtasksRelations = relations(saleSubtasks, ({ one }) => ({
  sale: one(sales, {
    fields: [saleSubtasks.saleId],
    references: [sales.id],
  }),
}))

// Calendar relations
export const calendarTypesRelations = relations(calendarTypes, ({ many }) => ({
  events: many(calendarEvents),
}))

export const calendarEventsRelations = relations(calendarEvents, ({ one, many }) => ({
  calendarType: one(calendarTypes, {
    fields: [calendarEvents.calendarTypeId],
    references: [calendarTypes.id],
  }),
  reminders: many(eventReminders),
}))

export const eventRemindersRelations = relations(eventReminders, ({ one }) => ({
  event: one(calendarEvents, {
    fields: [eventReminders.eventId],
    references: [calendarEvents.id],
  }),
}))

// Type exports for TypeScript
export type User = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert
export type Category = typeof categories.$inferSelect
export type NewCategory = typeof categories.$inferInsert
export type Owner = typeof owners.$inferSelect
export type NewOwner = typeof owners.$inferInsert
export type ExpenseCategory = typeof expenseCategories.$inferSelect
export type NewExpenseCategory = typeof expenseCategories.$inferInsert
export type ExpensePaidBy = typeof expensePaidBy.$inferSelect
export type NewExpensePaidBy = typeof expensePaidBy.$inferInsert
export type Expense = typeof expenses.$inferSelect
export type NewExpense = typeof expenses.$inferInsert
export type Todo = typeof todos.$inferSelect
export type NewTodo = typeof todos.$inferInsert
export type Subtask = typeof subtasks.$inferSelect
export type NewSubtask = typeof subtasks.$inferInsert
export type Collection = typeof collections.$inferSelect
export type NewCollection = typeof collections.$inferInsert
export type Product = typeof products.$inferSelect
export type NewProduct = typeof products.$inferInsert
export type Sale = typeof sales.$inferSelect
export type NewSale = typeof sales.$inferInsert
export type SaleChannel = typeof saleChannels.$inferSelect
export type NewSaleChannel = typeof saleChannels.$inferInsert
export type SaleSubtask = typeof saleSubtasks.$inferSelect
export type NewSaleSubtask = typeof saleSubtasks.$inferInsert
export type CalendarType = typeof calendarTypes.$inferSelect
export type NewCalendarType = typeof calendarTypes.$inferInsert
export type CalendarEvent = typeof calendarEvents.$inferSelect
export type NewCalendarEvent = typeof calendarEvents.$inferInsert
export type EventReminder = typeof eventReminders.$inferSelect
export type NewEventReminder = typeof eventReminders.$inferInsert
export type QuickLink = typeof quickLinks.$inferSelect
export type NewQuickLink = typeof quickLinks.$inferInsert
export type EmailSubscriber = typeof emailSubscribers.$inferSelect
export type NewEmailSubscriber = typeof emailSubscribers.$inferInsert
export type Note = typeof notes.$inferSelect
export type NewNote = typeof notes.$inferInsert

// Notes table
export const notes = pgTable('notes', {
  id: varchar('id', { length: 255 }).primaryKey(),
  userId: varchar('user_id', { length: 255 }).references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  content: text('content').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
})

// Email Templates table
export const emailTemplates = pgTable('email_templates', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  subject: text('subject').notNull(),
  htmlContent: text('html_content'),
  reactComponent: text('react_component'), // Stores the component name/type
  variables: jsonb('variables').$type<Record<string, unknown>>(), // Variable schema for template
  category: varchar('category', { length: 50 }).default('marketing').notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
})

// Email Campaigns table
export const emailCampaigns = pgTable('email_campaigns', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  templateId: varchar('template_id', { length: 255 }).references(() => emailTemplates.id, { onDelete: 'set null' }),
  status: varchar('status', { length: 50 }).default('draft').notNull(), // draft, scheduled, sending, sent, failed
  scheduledAt: timestamp('scheduled_at'),
  sentAt: timestamp('sent_at'),
  recipientCount: integer('recipient_count').default(0).notNull(),
  segmentRules: jsonb('segment_rules').$type<Record<string, unknown>>(), // Segmentation criteria
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
})

// Email Sends table (log of all sent emails)
export const emailSends = pgTable('email_sends', {
  id: varchar('id', { length: 255 }).primaryKey(),
  campaignId: varchar('campaign_id', { length: 255 }).references(() => emailCampaigns.id, { onDelete: 'cascade' }),
  recipientEmail: varchar('recipient_email', { length: 255 }).notNull(),
  templateId: varchar('template_id', { length: 255 }).references(() => emailTemplates.id, { onDelete: 'set null' }),
  status: varchar('status', { length: 50 }).notNull(), // pending, sent, delivered, opened, clicked, bounced, failed
  sentAt: timestamp('sent_at'),
  openedAt: timestamp('opened_at'),
  clickedAt: timestamp('clicked_at'),
  resendId: varchar('resend_id', { length: 255 }), // Resend's email ID for tracking
  errorMessage: text('error_message'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>(), // Additional tracking data
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

// Email Queue table
export const emailQueue = pgTable('email_queue', {
  id: varchar('id', { length: 255 }).primaryKey(),
  recipientEmail: varchar('recipient_email', { length: 255 }).notNull(),
  templateId: varchar('template_id', { length: 255 }).references(() => emailTemplates.id, { onDelete: 'cascade' }),
  variables: jsonb('variables').$type<Record<string, unknown>>(), // Template variables
  priority: integer('priority').default(5).notNull(), // 1-10, higher = more priority
  scheduledFor: timestamp('scheduled_for').defaultNow().notNull(),
  attempts: integer('attempts').default(0).notNull(),
  status: varchar('status', { length: 50 }).default('pending').notNull(), // pending, processing, sent, failed
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  processedAt: timestamp('processed_at'),
})

// Shared Designs table
// Customer share links, written and read by LABS (labs /design -> squarage.com/custom/[token]).
// Nothing in this app uses it. It is declared here because this repo owns the schema:
// drizzle-kit push drops tables it does not know about. Created by scripts/add-shared-designs-table.ts.
export const sharedDesigns = pgTable('shared_designs', {
  id: varchar('id', { length: 255 }).primaryKey(),
  // Unguessable link id. NOT unique: a link can carry several options, one row each, sharing the token
  token: varchar('token', { length: 64 }).notNull(),
  optionNumber: integer('option_number').notNull().default(1), // permanent within a link: never renumbered
  status: varchar('status', { length: 20 }).notNull().default('open'), // open, paid, revoked
  customerName: varchar('customer_name', { length: 255 }).notNull(),
  customerEmail: varchar('customer_email', { length: 255 }),
  priceCents: integer('price_cents').notNull(),
  currency: varchar('currency', { length: 3 }).notNull().default('USD'),
  shippingCents: integer('shipping_cents'), // null = Shopify calculates at checkout, 0 = free
  // What Shopify weighs the custom line at when it calculates shipping, and the product it was borrowed from
  shippingWeightLb: real('shipping_weight_lb'),
  shipsLike: varchar('ships_like', { length: 255 }),
  notes: text('notes').notNull().default(''),
  variant: varchar('variant', { length: 20 }).notNull(), // standard, corner, console; or materials (an invoice of line items)
  finish: varchar('finish', { length: 20 }).notNull(), // Walnut, Oak, Birch
  design: jsonb('design').$type<Record<string, unknown>>().notNull(), // labs saved-design object (an invoice: its lines)
  render: jsonb('render').$type<Record<string, unknown>>().notNull(), // resolved render params (an invoice: its lines again)
  svgPreview: text('svg_preview'),
  shopifyDraftOrderId: varchar('shopify_draft_order_id', { length: 255 }),
  shopifyDraftOrderName: varchar('shopify_draft_order_name', { length: 50 }),
  shopifyInvoiceUrl: text('shopify_invoice_url'),
  shopifyOrderName: varchar('shopify_order_name', { length: 50 }),
  statusCheckedAt: timestamp('status_checked_at'),
  paidAt: timestamp('paid_at'),
  revokedAt: timestamp('revoked_at'),
  // Storefront (migrations/0005_storefront.sql): the catalog variant a calculated link "ships like". Labs writes
  // it; admin only reads this table. No foreign key: a labs table, and a variant may go.
  shipsLikeVariantId: varchar('ships_like_variant_id', { length: 255 }),
  createdBy: varchar('created_by', { length: 255 }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('shared_designs_token_idx').on(table.token),
])

// Squarage Labs' studio data, written and read by LABS; nothing in this app uses either table.
// Declared here because this repo owns the schema (drizzle-kit push drops tables it does not know about).
// Created by scripts/add-labs-tables.ts.

// Labs' saved designs (the /design Custom tab): one list for the whole studio, never filtered by user.
export const labsDesigns = pgTable('labs_designs', {
  id: varchar('id', { length: 255 }).primaryKey(),              // client-minted `design-<ms>`: labs' saved nests / toolpaths reference it
  name: varchar('name', { length: 255 }).notNull(),
  shelfType: varchar('shelf_type', { length: 20 }).notNull(),   // flat | corner | chair | tiled | hanger | saturn | blobbed
  collection: varchar('collection', { length: 20 }).notNull(),  // warped | pose | tiled | lighting | blobbed
  variant: varchar('variant', { length: 40 }),                  // standard, corner, console, hanger, chair, saturnV2, speaker...
  params: jsonb('params').$type<Record<string, unknown>>().notNull(), // the design's flat param bag
  svgPreview: text('svg_preview'),
  createdBy: varchar('created_by', { length: 255 }),
  updatedBy: varchar('updated_by', { length: 255 }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  deletedAt: timestamp('deleted_at'),                           // soft delete: the id stays taken, so a stale browser's import cannot bring it back
})

// Labs' studio-wide tooling, one jsonb document per key: bit-presets, materials, sheet-presets (later: nests, toolpaths...).
export const labsSettings = pgTable('labs_settings', {
  key: varchar('key', { length: 64 }).primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  version: integer('version').notNull().default(1),             // +1 per write; a PUT quotes the version it read, 409 otherwise
  updatedBy: varchar('updated_by', { length: 255 }),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
})

// Squarage Labs' saved nests (a job's parts laid out on sheets) and saved toolpaths (a nest's cut
// list and tabs), one list each for the whole studio. Declared here so drizzle-kit push leaves
// them alone; created by scripts/add-labs-nest-tables.ts. Soft-deleted like labs_designs, so a
// browser that still holds one in localStorage cannot bring it back when it imports.
export const labsNests = pgTable('labs_nests', {
  id: varchar('id', { length: 255 }).primaryKey(),              // client-minted `nest-<ms>-<rand>`: toolpaths and the selection reference it
  name: varchar('name', { length: 255 }).notNull(),
  designId: varchar('design_id', { length: 255 }).notNull(),    // the job's first design (labs_designs id, a preset id or an uploaded design's)
  data: jsonb('data').$type<Record<string, unknown>>().notNull(), // the rest of labs' SavedNest: items, sheets, sheet sizes, the CNC params it was saved at
  createdBy: varchar('created_by', { length: 255 }),
  updatedBy: varchar('updated_by', { length: 255 }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  deletedAt: timestamp('deleted_at'),
})

export const labsToolpaths = pgTable('labs_toolpaths', {
  id: varchar('id', { length: 255 }).primaryKey(),              // client-minted `toolpath-<ms>-<rand>`
  name: varchar('name', { length: 255 }).notNull(),
  designId: varchar('design_id', { length: 255 }).notNull(),
  nestId: varchar('nest_id', { length: 255 }),                  // labs_nests id; null on rows saved without a nest
  data: jsonb('data').$type<Record<string, unknown>>().notNull(), // { editorState: { cutOps, sheetTabs } }: the G-code is rebuilt from it, never stored
  createdBy: varchar('created_by', { length: 255 }),
  updatedBy: varchar('updated_by', { length: 255 }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  deletedAt: timestamp('deleted_at'),
})

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

// The G-code a labs toolpath was saved with, so another computer downloads it instead of
// rebuilding it: the zip of its .nc files, cut into chunks a request can carry (3 MB). A set is
// whole once `total` rows are there. No soft delete: deleting the toolpath removes its rows.
export const labsToolpathGcode = pgTable('labs_toolpath_gcode', {
  toolpathId: varchar('toolpath_id', { length: 255 }).notNull(), // labs_toolpaths id
  seq: integer('seq').notNull(),                                 // 0-based chunk number
  total: integer('total').notNull(),                             // chunks in the set
  bytes: bytea('bytes').notNull(),
  meta: jsonb('meta').$type<Record<string, unknown>>().notNull(), // { machine, feeds, files, size, sha }, the same on every chunk
  createdBy: varchar('created_by', { length: 255 }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [primaryKey({ columns: [table.toolpathId, table.seq] })])

// One file run reported by Squarage Sender, the desktop app at the AltMill, through labs'
// POST /api/sender/runs. LABS' table: nothing here creates, alters, reads or writes it, and no
// migration of ours names it. Declared because this file lists every table in the shared database.
// Written once, never updated: a report whose id is already there is ignored, so the sender can
// retry. toolpath_id is a labs_toolpaths id with no foreign key: the toolpath may be deleted since.
// Created by the old admin's scripts/add-labs-sender-runs-table.ts (on `main` before the swap, not
// in this tree), so a database may not have it yet.
export const labsSenderRuns = pgTable('labs_sender_runs', {
  id: varchar('id', { length: 255 }).primaryKey(),               // minted by the sender, one per run
  toolpathId: varchar('toolpath_id', { length: 255 }).notNull(), // labs_toolpaths id (or a sender fixture's `fixture-…`)
  jobName: text('job_name').notNull(),                           // the toolpath's name when it was loaded
  fileName: text('file_name').notNull(),                         // the .nc inside the stored zip
  machine: varchar('machine', { length: 32 }).notNull(),         // labs MachineId
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }).notNull(),
  runSeconds: real('run_seconds').notNull(),                     // streaming time, pauses and bit changes left out
  outcome: varchar('outcome', { length: 16 }).notNull(),         // done, stopped, failed
  stopReason: varchar('stop_reason', { length: 32 }),            // operator, alarm, watchdog, connection-lost, remote
  lineReached: integer('line_reached').notNull(),                // sendable lines acknowledged
  totalLines: integer('total_lines').notNull(),                  // sendable lines in the file
  createdBy: varchar('created_by', { length: 255 }),             // always `sender`
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

// The rebuild's tables (stage 2, the office tools). Created by migrations/0001_office_tools.sql, applied by
// scripts/migrate.ts; this declares the same columns, constraints and indexes by the same names. Days are
// 'YYYY-MM-DD' strings (`date`, read as strings), times 'HH:MM', instants timestamp with time zone.
const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()

export const projects = pgTable('projects', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: text('name').notNull(),
  notes: text('notes').notNull().default(''),
  doneAt: timestamp('done_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const projectLinks = pgTable('project_links', {
  id: varchar('id', { length: 255 }).primaryKey(),
  projectId: varchar('project_id', { length: 255 }).notNull().references(() => projects.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  url: text('url').notNull(),                                   // stored only through safeHttpUrl
  position: integer('position').notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const TASK_REPEATS = ['weekly', 'monthly', 'quarterly', 'yearly'] as const
export const tasks = pgTable('tasks', {
  id: varchar('id', { length: 255 }).primaryKey(),
  title: text('title').notNull(),
  ownerId: varchar('owner_id', { length: 255 }).references(() => users.id, { onDelete: 'set null' }),
  dueDay: date('due_day', { mode: 'string' }),
  notes: text('notes').notNull().default(''),
  projectId: varchar('project_id', { length: 255 }).references(() => projects.id, { onDelete: 'cascade' }),
  repeat: varchar('repeat', { length: 20, enum: TASK_REPEATS }),
  repeatAnchorDay: smallint('repeat_anchor_day'),               // the day of the month the series aims for
  repeatOfId: varchar('repeat_of_id', { length: 255 }),         // the task whose completion made this one; no foreign key
  completedAt: timestamp('completed_at', { withTimezone: true }),
  legacyTodoId: varchar('legacy_todo_id', { length: 255 }).unique(), // the old todos row it was carried over from
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  index('tasks_completed_at_due_day_idx').on(table.completedAt, table.dueDay),
  index('tasks_project_id_idx').on(table.projectId),
  check('tasks_repeat_check', sql`${table.repeat} is null or ${table.repeat} in ('weekly', 'monthly', 'quarterly', 'yearly')`),
])

export const EVENT_REPEATS = ['daily', 'weekly', 'monthly', 'yearly'] as const
export const events = pgTable('events', {
  id: varchar('id', { length: 255 }).primaryKey(),
  title: text('title').notNull(),
  startDay: date('start_day', { mode: 'string' }).notNull(),
  endDay: date('end_day', { mode: 'string' }).notNull(),
  startTime: varchar('start_time', { length: 5 }),             // both times null: all day
  endTime: varchar('end_time', { length: 5 }),
  location: text('location').notNull().default(''),
  notes: text('notes').notNull().default(''),
  repeat: varchar('repeat', { length: 20, enum: EVENT_REPEATS }),
  repeatUntil: date('repeat_until', { mode: 'string' }),
  projectId: varchar('project_id', { length: 255 }).references(() => projects.id, { onDelete: 'set null' }),
  legacyEventId: varchar('legacy_event_id', { length: 255 }).unique(), // the old calendar_events row it was carried over from
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  index('events_start_day_idx').on(table.startDay),
  index('events_project_id_idx').on(table.projectId),
  check('events_days_check', sql`${table.endDay} >= ${table.startDay}`),
  check('events_times_check', sql`(${table.startTime} is null) = (${table.endTime} is null)`),
  check('events_repeat_check', sql`${table.repeat} is null or ${table.repeat} in ('daily', 'weekly', 'monthly', 'yearly')`),
])

// The office's settings, one text value per key (lead_time_days: src/settings/queries.ts).
export const settings = pgTable('settings', {
  key: varchar('key', { length: 100 }).primaryKey(),
  value: text('value').notNull(),
  updatedAt: updatedAt(),
})

// Which migrations/ files have been applied. Created by scripts/migrate.ts itself.
export const adminMigrations = pgTable('admin_migrations', {
  name: varchar('name', { length: 255 }).primaryKey(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).defaultNow().notNull(),
  // sha256 of the file as applied; null for a file applied before checksums were kept, until the runner fills it
  checksum: text('checksum'),
})

// The rebuild's tables (stage 3, orders and schedule). Created by migrations/0002_orders.sql, declared here
// by the same names, as the stage 2 tables above are.

// Marks a user whose password has changed since proofs began; a token with no proof is then refused. Nothing
// compares the time.
export const sessionCutoffs = pgTable('session_cutoffs', {
  userId: varchar('user_id', { length: 255 }).primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  validAfter: timestamp('valid_after', { withTimezone: true }).notNull(),
})

export const ORDER_SOURCES = ['manual', 'legacy', 'stripe', 'custom_link'] as const
export const DELIVERIES = ['shipping', 'local_delivery', 'pickup'] as const
export const PAID_VIAS = ['shopify', 'cash', 'transfer', 'stripe', 'other'] as const
// Where an order stands (migrations/0006_order_steps.sql). The fourth is a shipping order's `shipped` or a pickup's
// `ready_for_pickup`, the fifth `delivered` or `picked_up`; a local delivery has no fourth. Null in the column is `placed`.
export const ORDER_STEPS = ['placed', 'in_production', 'built', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up'] as const
export const orders = pgTable('orders', {
  id: varchar('id', { length: 255 }).primaryKey(),
  number: integer('number').generatedAlwaysAsIdentity().unique(), // the order's number a person reads
  source: varchar('source', { length: 20, enum: ORDER_SOURCES }).notNull(),
  customerName: text('customer_name').notNull(),
  customerEmail: text('customer_email').notNull().default(''),
  delivery: varchar('delivery', { length: 20, enum: DELIVERIES }).notNull().default('shipping'),
  address: text('address').notNull().default(''),
  channel: text('channel').notNull().default(''),
  shippingCents: integer('shipping_cents').notNull().default(0),
  taxCents: integer('tax_cents').notNull().default(0),
  placedDay: date('placed_day', { mode: 'string' }).notNull(),
  paidDay: date('paid_day', { mode: 'string' }),                // set with dueDay, or neither
  paidVia: varchar('paid_via', { length: 20, enum: PAID_VIAS }),
  dueDay: date('due_day', { mode: 'string' }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  // no onDelete: a project an order points at cannot be deleted from under it
  projectId: varchar('project_id', { length: 255 }).notNull().unique().references(() => projects.id),
  legacySaleId: varchar('legacy_sale_id', { length: 255 }).unique(), // the old sales row it was carried over from
  // Stage 5, Stripe (migrations/0004_payments.sql), all nullable: the payment link's token, the one open
  // Checkout Session, the PaymentIntent that paid, what Stripe took and when, a bank payment clearing since,
  // what was refunded, and the labs share the order came from
  payToken: varchar('pay_token', { length: 64 }).unique(),
  stripeSessionId: text('stripe_session_id'),
  stripePaymentIntentId: text('stripe_payment_intent_id').unique(),
  stripePaidCents: integer('stripe_paid_cents'),
  stripePaidAt: timestamp('stripe_paid_at', { withTimezone: true }),
  paymentPendingAt: timestamp('payment_pending_at', { withTimezone: true }),
  refundedCents: integer('refunded_cents'),
  shareToken: varchar('share_token', { length: 64 }).unique(),
  // Storefront (migrations/0005_storefront.sql): the page a customer reads their order on, the website checkout
  // it came from (no foreign key), the option of the link it paid, the contact phone, the address as data, the
  // shipping option picked, and a discount: what Stripe took off for a discount code on the website's checkout, and
  // the code (its text when admin made it, else the Stripe promotion code's id: src/store/paidStatements.ts)
  statusToken: varchar('status_token', { length: 64 }).unique(),
  checkoutId: varchar('checkout_id', { length: 255 }).unique(),
  shareOption: integer('share_option'),
  customerPhone: text('customer_phone'),
  shipTo: jsonb('ship_to').$type<Record<string, unknown>>(),
  shippingService: text('shipping_service'),
  discountCents: integer('discount_cents').notNull().default(0),
  discountCode: text('discount_code'),
  // Orders redesign (migrations/0006_order_steps.sql): the saved step (null = placed) and the day each step was reached
  step: varchar('step', { length: 20, enum: ORDER_STEPS }),
  stepDays: jsonb('step_days').$type<Record<string, string>>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  check('orders_step_check', sql`${table.step} is null or ${table.step} in ('placed', 'in_production', 'built', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up')`),
  check('orders_discount_cents_check', sql`${table.discountCents} >= 0`),
  check('orders_source_check', sql`${table.source} in ('manual', 'legacy', 'stripe', 'custom_link')`),
  check('orders_delivery_check', sql`${table.delivery} in ('shipping', 'local_delivery', 'pickup')`),
  check('orders_shipping_cents_check', sql`${table.shippingCents} >= 0`),
  check('orders_tax_cents_check', sql`${table.taxCents} >= 0`),
  check('orders_paid_via_check', sql`${table.paidVia} is null or ${table.paidVia} in ('shopify', 'cash', 'transfer', 'stripe', 'other')`),
  check('orders_paid_due_check', sql`(${table.paidDay} is null) = (${table.dueDay} is null)`),
])

// One row per Stripe event the webhook handled (stage 5), recorded in the same batch as its effect, so a
// repeated delivery does nothing. order_id has no foreign key: an order may be deleted after its event.
export const stripeEvents = pgTable('stripe_events', {
  id: varchar('id', { length: 255 }).primaryKey(), // Stripe's event id
  type: text('type').notNull(),
  objectId: text('object_id').notNull(),
  orderId: varchar('order_id', { length: 255 }),
  outcome: varchar('outcome', { length: 40 }).notNull(), // one of OUTCOMES (src/payments/payment.ts); no check, so a new one needs no migration
  createdAt: createdAt(),
})

export const ITEM_STATES = ['to_build', 'building', 'ready', 'delivered'] as const
export const orderItems = pgTable('order_items', {
  id: varchar('id', { length: 255 }).primaryKey(),
  orderId: varchar('order_id', { length: 255 }).notNull().references(() => orders.id, { onDelete: 'cascade' }),
  position: integer('position').notNull().default(0),
  title: text('title').notNull(),
  collection: text('collection').notNull().default(''),
  quantity: integer('quantity').notNull().default(1),
  unitCents: integer('unit_cents').notNull(),
  fromStock: boolean('from_stock').notNull().default(false),
  state: varchar('state', { length: 20, enum: ITEM_STATES }).notNull().default('to_build'),
  taskId: varchar('task_id', { length: 255 }).unique().references(() => tasks.id, { onDelete: 'set null' }),
  legacySaleId: varchar('legacy_sale_id', { length: 255 }).unique(), // the old sales row it was carried over from
  // the catalog entry a line was picked from (stage 4); the line keeps its own title, collection and price
  productId: varchar('product_id', { length: 255 }).references(() => catalogProducts.id, { onDelete: 'set null' }),
  variantId: varchar('variant_id', { length: 255 }).references(() => catalogVariants.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  index('order_items_order_id_idx').on(table.orderId),
  check('order_items_quantity_check', sql`${table.quantity} >= 1 and ${table.quantity} <= 999`),
  check('order_items_unit_cents_check', sql`${table.unitCents} >= 0 and ${table.unitCents} <= 999999999`),
  check('order_items_state_check', sql`${table.state} in ('to_build', 'building', 'ready', 'delivered')`),
])

// The rebuild's tables (stage 4, products). Created by migrations/0003_catalog.sql, declared here by the same
// names. catalog_*, so they never meet the old tracker's products and collections above.
export const catalogCollections = pgTable('catalog_collections', {
  id: varchar('id', { length: 255 }).primaryKey(),
  handle: varchar('handle', { length: 100 }).notNull().unique(),
  title: varchar('title', { length: 100 }).notNull(),
  position: integer('position').notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const catalogProducts = pgTable('catalog_products', {
  id: varchar('id', { length: 255 }).primaryKey(),
  handle: varchar('handle', { length: 200 }).notNull().unique(),
  title: varchar('title', { length: 200 }).notNull(),
  description: text('description').notNull().default(''),
  sizeText: text('size_text').notNull().default(''),
  productType: varchar('product_type', { length: 100 }).notNull().default(''),
  tags: jsonb('tags').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  // no onDelete: a collection in use cannot be deleted
  collectionId: varchar('collection_id', { length: 255 }).references(() => catalogCollections.id),
  optionNames: jsonb('option_names').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  // a labs preset id or a labs_designs id; no foreign key
  designId: varchar('design_id', { length: 255 }),
  onWebsite: boolean('on_website').notNull().default(false),
  position: integer('position').notNull().default(0),
  shopifyId: varchar('shopify_id', { length: 255 }).unique(),
  // Storefront: how it ships (parcels or freight); null = not set
  shipping: jsonb('shipping').$type<Record<string, unknown>>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const catalogVariants = pgTable('catalog_variants', {
  id: varchar('id', { length: 255 }).primaryKey(),
  productId: varchar('product_id', { length: 255 }).notNull().references(() => catalogProducts.id, { onDelete: 'cascade' }),
  position: integer('position').notNull().default(0),
  optionValues: jsonb('option_values').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  priceCents: integer('price_cents').notNull(),
  weightLb: integer('weight_lb'),
  forSale: boolean('for_sale').notNull().default(true),
  shopifyId: varchar('shopify_id', { length: 255 }).unique(),
  // Storefront: an override of the product's shipping; null = not set
  shipping: jsonb('shipping').$type<Record<string, unknown>>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  index('catalog_variants_product_id_idx').on(table.productId),
  check('catalog_variants_price_cents_check', sql`${table.priceCents} >= 0 and ${table.priceCents} <= 999999999`),
  check('catalog_variants_weight_lb_check', sql`${table.weightLb} is null or ${table.weightLb} >= 0`),
])

export const catalogPhotos = pgTable('catalog_photos', {
  id: varchar('id', { length: 255 }).primaryKey(),
  productId: varchar('product_id', { length: 255 }).notNull().references(() => catalogProducts.id, { onDelete: 'cascade' }),
  position: integer('position').notNull().default(0),
  url: text('url').notNull(),
  pathname: text('pathname').notNull(),
  alt: text('alt').notNull().default(''),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  contentType: varchar('content_type', { length: 100 }).notNull(),
  bytes: integer('bytes').notNull(),
  isDimensions: boolean('is_dimensions').notNull().default(false),
  variantId: varchar('variant_id', { length: 255 }).references(() => catalogVariants.id, { onDelete: 'set null' }),
  shopifyId: varchar('shopify_id', { length: 255 }).unique(),
  // Storefront: the option values (sizes, finishes, colours) the photo shows, each one of the product's own
  optionValues: jsonb('option_values').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  index('catalog_photos_product_id_idx').on(table.productId),
  check('catalog_photos_width_check', sql`${table.width} > 0`),
  check('catalog_photos_height_check', sql`${table.height} > 0`),
  check('catalog_photos_bytes_check', sql`${table.bytes} >= 0`),
])

// Storefront (migrations/0005_storefront.sql). A website checkout: its frozen lines, contact, address, offers
// and the one open Stripe session. order_id and project_id have no foreign key: the rows exist only after payment.
export const CHECKOUT_KINDS = ['cart', 'link'] as const
export const CHECKOUT_STATUSES = ['open', 'completed', 'expired'] as const
export const CHECKOUT_DELIVERIES = ['ship', 'pickup'] as const
export const checkouts = pgTable('checkouts', {
  id: varchar('id', { length: 255 }).primaryKey(),
  kind: varchar('kind', { length: 20, enum: CHECKOUT_KINDS }).notNull(),
  status: varchar('status', { length: 20, enum: CHECKOUT_STATUSES }).notNull().default('open'),
  orderId: varchar('order_id', { length: 255 }).unique(),
  projectId: varchar('project_id', { length: 255 }),
  statusToken: varchar('status_token', { length: 64 }).unique(),
  stripeSessionId: text('stripe_session_id').unique(),
  stripePaymentIntentId: text('stripe_payment_intent_id'),
  shareToken: varchar('share_token', { length: 64 }),
  shareOption: integer('share_option'),
  shareFingerprint: text('share_fingerprint'),
  lines: jsonb('lines').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
  subtotalCents: integer('subtotal_cents').notNull().default(0),
  customerName: text('customer_name'),
  customerEmail: text('customer_email'),
  customerPhone: text('customer_phone'),
  delivery: varchar('delivery', { length: 20, enum: CHECKOUT_DELIVERIES }).notNull().default('ship'),
  shipTo: jsonb('ship_to').$type<Record<string, unknown>>(),
  // An object, never an array: { options, selectedId, totals } (src/store/checkout.ts StoredOffers); null while an
  // address is in flight or none is stored. Read with raw SQL and zod. A type only: no migration.
  offers: jsonb('offers').$type<Record<string, unknown>>(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  index('checkouts_share_token_idx').on(table.shareToken),
  check('checkouts_kind_check', sql`${table.kind} in ('cart', 'link')`),
  check('checkouts_status_check', sql`${table.status} in ('open', 'completed', 'expired')`),
  check('checkouts_delivery_check', sql`${table.delivery} in ('ship', 'pickup')`),
  check('checkouts_subtotal_cents_check', sql`${table.subtotalCents} >= 0`),
])

// A parcel's label and tracking, bought in admin or pasted by hand. status has no check: carriers' words vary.
export const shipments = pgTable('shipments', {
  id: varchar('id', { length: 255 }).primaryKey(),
  orderId: varchar('order_id', { length: 255 }).notNull().references(() => orders.id, { onDelete: 'cascade' }),
  carrier: text('carrier'),
  service: text('service'),
  trackingNumber: text('tracking_number'),
  trackingUrl: text('tracking_url'),
  labelUrl: text('label_url'),
  shippoTransactionId: text('shippo_transaction_id').unique(),
  costCents: integer('cost_cents'),
  status: varchar('status', { length: 20 }).notNull(),
  shippedAt: timestamp('shipped_at', { withTimezone: true }),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  index('shipments_order_id_idx').on(table.orderId),
  check('shipments_cost_cents_check', sql`${table.costCents} is null or ${table.costCents} >= 0`),
])

// One row per email the storefront sends: the order's confirmation, and a shipped notice per shipment.
// kind and status have no check, so a new one needs no migration; these lists are today's known values.
// The column has no check (migration 0005), so a new kind needs no migration. src/mail/orderMail.ts mirrors the list (a test holds them equal).
export const ORDER_EMAIL_KINDS = ['confirmation', 'shipped', 'in_production', 'built', 'ready_for_pickup', 'receipt'] as const
export const ORDER_EMAIL_STATUSES = ['queued', 'sent', 'failed'] as const
export const orderEmails = pgTable('order_emails', {
  id: varchar('id', { length: 255 }).primaryKey(),
  orderId: varchar('order_id', { length: 255 }).notNull().references(() => orders.id, { onDelete: 'cascade' }),
  shipmentId: varchar('shipment_id', { length: 255 }).references(() => shipments.id, { onDelete: 'cascade' }),
  kind: varchar('kind', { length: 20, enum: ORDER_EMAIL_KINDS }).notNull(),
  toEmail: text('to_email').notNull(),
  status: varchar('status', { length: 20, enum: ORDER_EMAIL_STATUSES }).notNull().default('queued'),
  resendId: text('resend_id'),
  error: text('error'),
  createdAt: createdAt(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
}, (table) => [
  index('order_emails_order_id_idx').on(table.orderId),
  uniqueIndex('order_emails_order_kind_unique').on(table.orderId, table.kind).where(sql`${table.shipmentId} is null`),
  uniqueIndex('order_emails_shipment_kind_unique').on(table.shipmentId, table.kind).where(sql`${table.shipmentId} is not null`),
])

// Type exports for new email tables
export type EmailTemplate = typeof emailTemplates.$inferSelect
export type NewEmailTemplate = typeof emailTemplates.$inferInsert
export type EmailCampaign = typeof emailCampaigns.$inferSelect
export type NewEmailCampaign = typeof emailCampaigns.$inferInsert
export type EmailSend = typeof emailSends.$inferSelect
export type NewEmailSend = typeof emailSends.$inferInsert
export type EmailQueue = typeof emailQueue.$inferSelect
export type NewEmailQueue = typeof emailQueue.$inferInsert
export type RolePermission = typeof rolePermissions.$inferSelect
export type NewRolePermission = typeof rolePermissions.$inferInsert
