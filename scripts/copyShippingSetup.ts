/**
 * The body of `scripts/copy-shipping-setup.ts`: carries the shipping set-up made on one database (the copy) to
 * another (production) whose products were copied before that set-up existed. Both databases are handed in, so a
 * test stands them in. A dry run unless `--apply`, which must name the target (`--host <label>`) and writes every
 * change in one all-or-nothing batch.
 *
 * What is carried, matched by id (the product copy kept every id):
 * - `catalog_products.shipping` and `catalog_variants.shipping`: a product goes whole (its value and its
 *   variants' overrides) or not at all, and only while the target's product and every one of its variants hold
 *   none. A product already set on the target is the owner's and is left alone.
 * - `catalog_photos.option_values`: only into a photo of the same product that still holds `[]`, and only values
 *   that are the target product's own. `scripts/backfill-photo-options.ts` fills what is left by the file names.
 * - Settings `local_delivery` and `shipping_handling`, inserted only where the target has no row. Never
 *   `ship_from`: it is the studio's name, address, phone and email, typed on the target by the owner.
 *
 * Never printed: a setting's value, an address, a connection. Printed: the two labels, product handles (public
 * product names), ids of rows with no match, counts.
 */
import { localDeliverySchema, handlingSchema, HANDLING_KEY, LOCAL_DELIVERY_KEY, SHIP_FROM_KEY } from '@/settings/shippingValues'
import { parseProductShipping } from '@/shipping/productShipping'
import { STATE_WORDS, shippingStateOf, type ShippingState } from '@/shipping/shippingSetup'
import { RunnerError, hostLabelOf, requireHostForApply, safeErrorLine } from './migrations'

/** The settings this copies (no address in them), and the one it never copies. */
export const COPIED_SETTINGS = [LOCAL_DELIVERY_KEY, HANDLING_KEY] as const
export const LEFT_SETTINGS = [SHIP_FROM_KEY] as const

export type SetupRows = {
  products: Array<{ id: string; handle: string; shipping: unknown }>
  variants: Array<{ id: string; productId: string; optionValues: string[]; shipping: unknown }>
  photos: Array<{ id: string; productId: string; optionValues: string[] }>
  /** The settings rows of COPIED_SETTINGS and LEFT_SETTINGS, by key, as stored. */
  settings: Record<string, string>
}

/**
 * copy: written. same: the target already holds exactly this. kept: the target holds its own, left alone.
 * missing: no product with this id on the target. variants: its overrides cannot be matched one to one.
 * unreadable: a value the app would not read. none: nothing set on the source.
 */
export type ProductOutcome = 'copy' | 'same' | 'kept' | 'missing' | 'variants' | 'unreadable' | 'none'
export type ProductLine = { id: string; handle: string; state: ShippingState; outcome: ProductOutcome; overrides: number }

export type SettingLine = { key: string; outcome: 'copy' | 'same' | 'kept' | 'unset' | 'unreadable' | 'never'; setOnTarget: boolean }

export type ShippingCopyPlan = {
  products: ProductLine[]
  productWrites: Array<{ id: string; shipping: unknown }>
  variantWrites: Array<{ id: string; productId: string; shipping: unknown }>
  photoWrites: Array<{ id: string; productId: string; optionValues: string[] }>
  photos: { toCopy: number; same: number; kept: number; missing: string[]; foreign: string[] }
  settings: SettingLine[]
  settingWrites: Array<{ key: string; value: string }>
  /** Products on the target that the source does not have (made there by hand): left alone. */
  targetOnly: number
}

export type Statement = { text: string; params: unknown[]; kind: 'product' | 'variant' | 'guard' | 'photo' | 'setting' }

/**
 * The text a product's guard fails with, then the product's id: the run reads that id out of the database's error
 * (and nothing else of it). The guard fails by casting this text to an integer, the one way plain SQL can stop a
 * non-interactive batch with words of its own.
 */
export const GUARD_MARK = 'copy-shipping-setup: changed during the run:'

const isSet = (value: unknown) => value !== null && value !== undefined

/** Deep equality for JSON values (object key order does not matter). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

function settingValid(key: string, stored: string): boolean {
  try {
    const value = JSON.parse(stored)
    if (key === LOCAL_DELIVERY_KEY) return localDeliverySchema.safeParse(value).success
    if (key === HANDLING_KEY) return handlingSchema.safeParse(value).success
  } catch {
    return false
  }
  return false
}

export function planShippingCopy(source: SetupRows, target: SetupRows): ShippingCopyPlan {
  const plan: ShippingCopyPlan = {
    products: [],
    productWrites: [],
    variantWrites: [],
    photoWrites: [],
    photos: { toCopy: 0, same: 0, kept: 0, missing: [], foreign: [] },
    settings: [],
    settingWrites: [],
    targetOnly: 0,
  }
  const targetProducts = new Map(target.products.map((p) => [p.id, p]))
  const variantsOf = (rows: SetupRows, productId: string) => rows.variants.filter((v) => v.productId === productId)
  const sourceIds = new Set(source.products.map((p) => p.id))
  plan.targetOnly = target.products.filter((p) => !sourceIds.has(p.id)).length

  for (const product of [...source.products].sort((a, b) => a.handle.localeCompare(b.handle))) {
    const variants = variantsOf(source, product.id)
    const overrides = variants.filter((v) => isSet(v.shipping))
    const line: ProductLine = { id: product.id, handle: product.handle, state: shippingStateOf(product.shipping, variants.map((v) => v.shipping)), outcome: 'none', overrides: overrides.length }
    plan.products.push(line)
    if (!isSet(product.shipping) && overrides.length === 0) continue
    // Every value set on the source must be one the app reads, or the product is not carried at all
    if ((isSet(product.shipping) && parseProductShipping(product.shipping) === null) || overrides.some((v) => parseProductShipping(v.shipping) === null)) {
      line.outcome = 'unreadable'
      continue
    }
    const there = targetProducts.get(product.id)
    if (!there) {
      line.outcome = 'missing'
      continue
    }
    const thereVariants = variantsOf(target, product.id)
    const thereById = new Map(thereVariants.map((v) => [v.id, v]))
    if (isSet(there.shipping) || thereVariants.some((v) => isSet(v.shipping))) {
      const same = sameValue(there.shipping ?? null, product.shipping ?? null) && variants.length === thereVariants.length && variants.every((v) => thereById.has(v.id) && sameValue(thereById.get(v.id)!.shipping ?? null, v.shipping ?? null))
      line.outcome = same ? 'same' : 'kept'
      continue
    }
    // Overrides differ by variant: the target's variants must be the source's, one to one, or a variant would fall
    // back to the product's boxes unseen (the Shipping card's save refuses the same, a variant added since)
    if (overrides.length > 0) {
      const sourceVariantIds = new Set(variants.map((v) => v.id))
      const oneToOne = thereVariants.length === variants.length && thereVariants.every((v) => sourceVariantIds.has(v.id))
      if (!oneToOne) {
        line.outcome = 'variants'
        continue
      }
    }
    line.outcome = 'copy'
    if (isSet(product.shipping)) plan.productWrites.push({ id: product.id, shipping: product.shipping })
    for (const v of overrides) plan.variantWrites.push({ id: v.id, productId: product.id, shipping: v.shipping })
  }

  const targetPhotos = new Map(target.photos.map((p) => [p.id, p]))
  for (const photo of source.photos) {
    if (photo.optionValues.length === 0) continue
    const there = targetPhotos.get(photo.id)
    if (!there || there.productId !== photo.productId) {
      plan.photos.missing.push(photo.id)
      continue
    }
    if (there.optionValues.length > 0) {
      if (sameValue(there.optionValues, photo.optionValues)) plan.photos.same++
      else plan.photos.kept++
      continue
    }
    const own = new Set(variantsOf(target, photo.productId).flatMap((v) => v.optionValues))
    if (!photo.optionValues.every((value) => own.has(value))) {
      plan.photos.foreign.push(photo.id)
      continue
    }
    plan.photos.toCopy++
    plan.photoWrites.push({ id: photo.id, productId: photo.productId, optionValues: photo.optionValues })
  }

  for (const key of COPIED_SETTINGS) {
    const from = source.settings[key]
    const to = target.settings[key]
    const setOnTarget = to !== undefined
    if (from === undefined) plan.settings.push({ key, outcome: 'unset', setOnTarget })
    else if (!settingValid(key, from)) plan.settings.push({ key, outcome: 'unreadable', setOnTarget })
    else if (setOnTarget) plan.settings.push({ key, outcome: sameValue(safeJson(to), safeJson(from)) ? 'same' : 'kept', setOnTarget })
    else {
      plan.settings.push({ key, outcome: 'copy', setOnTarget })
      plan.settingWrites.push({ key, value: from })
    }
  }
  for (const key of LEFT_SETTINGS) plan.settings.push({ key, outcome: 'never', setOnTarget: target.settings[key] !== undefined })
  return plan
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** At most ten ids, then how many more: a list a person can read. */
export const MAX_IDS = 10
const idList = (ids: readonly string[]) => (ids.length > MAX_IDS ? `${ids.slice(0, MAX_IDS).join(', ')} and ${ids.length - MAX_IDS} more` : ids.join(', '))

const PRODUCT_WORDS: Record<ProductOutcome, string> = {
  copy: 'copy',
  same: 'already the same on the target',
  kept: 'set on the target already, left alone',
  missing: 'not in the target, skipped',
  variants: "its variants on the target are not the source's one to one, skipped",
  unreadable: 'a value the app cannot read, skipped',
  none: 'nothing set on the source',
}

const SETTING_WORDS: Record<SettingLine['outcome'], string> = {
  copy: 'copy',
  same: 'already the same on the target',
  kept: 'set on the target already, left alone',
  unset: 'not set on the source',
  unreadable: 'a value the app cannot read on the source, skipped',
  never: 'never copied (an address and an email: the owner types it on the target)',
}

/** What the script prints: handles, boxes or freight, outcomes, ids of rows with no match, counts. Never a value. */
export function summaryLines(plan: ShippingCopyPlan): string[] {
  const lines: string[] = ['Products:']
  for (const p of plan.products) {
    const kind = p.outcome === 'none' ? STATE_WORDS.not_set : p.outcome === 'unreadable' ? 'unreadable' : STATE_WORDS[p.state]
    const extra = p.outcome === 'missing' || p.outcome === 'variants' ? ` (id ${p.id})` : p.overrides > 0 && p.outcome === 'copy' ? ` (boxes differ by variant: ${some(p.overrides, 'variant')})` : ''
    lines.push(`  ${p.handle}: ${kind}, ${PRODUCT_WORDS[p.outcome]}${extra}`)
  }
  if (plan.targetOnly > 0) lines.push(`  ${some(plan.targetOnly, 'product')} on the target only, left alone`)
  lines.push('Photo option values:')
  lines.push(`  ${plan.photos.toCopy} to copy, ${plan.photos.same} already the same, ${plan.photos.kept} set on the target already (left alone)`)
  if (plan.photos.missing.length > 0) lines.push(`  not in the target under the same product, skipped (${plan.photos.missing.length}): ${idList(plan.photos.missing)}`)
  if (plan.photos.foreign.length > 0) lines.push(`  values the target's product does not have, skipped (${plan.photos.foreign.length}): ${idList(plan.photos.foreign)}`)
  lines.push('Settings:')
  for (const s of plan.settings) lines.push(`  ${s.key}: ${SETTING_WORDS[s.outcome]}${s.outcome === 'never' ? (s.setOnTarget ? '; set on the target' : '; NOT set on the target yet') : ''}`)
  const copied = plan.products.filter((p) => p.outcome === 'copy').length
  lines.push('updated_at set to now on each row written, as the Shipping card\'s own save does.')
  lines.push(`To write: ${some(copied, 'product')} (${plan.productWrites.length} product values, ${some(plan.variantWrites.length, 'variant override')}), ${some(plan.photoWrites.length, 'photo')}, ${some(plan.settingWrites.length, 'setting')}.`)
  return lines
}

/**
 * One statement per row, each filling only what is still empty, so a run twice (or a change in between) writes
 * nothing over. `updated_at = now()` on each row written, as the Shipping card's own save does to the same rows
 * (`writeSetup`, src/shipping/setupStatements.ts) and as the photo backfill does to a photo.
 *
 * A product is the owner's or the copy's, never half of each: after a product's statements comes its guard, which
 * fails the whole batch (one transaction, so nothing at all is written) unless the product and every one of its
 * variants now hold exactly what the plan wrote (a variant with no override: null). A Shipping card saved on the
 * target between this run's read and its write is the only way to fail it.
 */
export function statementsFor(plan: ShippingCopyPlan): Statement[] {
  const copied = plan.products.filter((p) => p.outcome === 'copy')
  const perProduct = copied.flatMap((p): Statement[] => {
    const value = plan.productWrites.find((w) => w.id === p.id)
    const overrides = plan.variantWrites.filter((w) => w.productId === p.id)
    return [
      ...(value
        ? [{ kind: 'product' as const, text: 'update catalog_products set shipping = $1::jsonb, updated_at = now() where id = $2 and shipping is null returning id', params: [JSON.stringify(value.shipping), p.id] }]
        : []),
      ...overrides.map((w) => ({
        kind: 'variant' as const,
        text: 'update catalog_variants set shipping = $1::jsonb, updated_at = now() where id = $2 and product_id = $3 and shipping is null returning id',
        params: [JSON.stringify(w.shipping), w.id, w.productId],
      })),
      {
        kind: 'guard' as const,
        // clock_timestamp() is volatile: without it Postgres folds the constant cast while planning, and the
        // guard would fail every batch, met or not (seen on a real database). It adds an empty string.
        text: `select ('${GUARD_MARK} ' || $1::text || substr(clock_timestamp()::text, 1, 0))::int
          where (select shipping from catalog_products where id = $1) is distinct from $2::jsonb
             or exists (select 1 from catalog_variants v where v.product_id = $1
               and v.shipping is distinct from (select x.shipping from jsonb_to_recordset($3::jsonb) as x(id text, shipping jsonb) where x.id = v.id))`,
        params: [p.id, value ? JSON.stringify(value.shipping) : null, JSON.stringify(overrides.map((w) => ({ id: w.id, shipping: w.shipping })))],
      },
    ]
  })
  return [
    ...perProduct,
    ...plan.photoWrites.map((w) => ({
      kind: 'photo' as const,
      text: "update catalog_photos set option_values = $1::jsonb, updated_at = now() where id = $2 and product_id = $3 and option_values = '[]'::jsonb returning id",
      params: [JSON.stringify(w.optionValues), w.id, w.productId],
    })),
    ...plan.settingWrites.map((w) => ({
      kind: 'setting' as const,
      text: 'insert into settings (key, value) values ($1, $2) on conflict (key) do nothing returning key',
      params: [w.key, w.value],
    })),
  ]
}

/** The product id a guard's failure names, read from the error's own message with nothing else of it; null when it is not a guard's. */
export function guardedProductOf(error: unknown): string | null {
  const message = error instanceof Error ? error.message : ''
  const at = message.indexOf(GUARD_MARK)
  if (at < 0) return null
  const id = /^ ([A-Za-z0-9_:.-]{1,255})"/.exec(message.slice(at + GUARD_MARK.length))
  return id ? id[1] : null
}

export type SetupDatabase = { read: () => Promise<SetupRows> }
export type ShippingCopyDeps = {
  source: SetupDatabase
  target: SetupDatabase
  /** Every statement in one non-interactive transaction; answers how many rows each touched. */
  write: (statements: Statement[]) => Promise<number[]>
}

const USAGE =
  'Usage: SOURCE_DATABASE_URL=... DATABASE_URL=... npx tsx scripts/copy-shipping-setup.ts --production [--apply --host <target label>]\n' +
  '   or: npx tsx scripts/copy-shipping-setup.ts --e2e [--apply --host <label>]   (the copy into the tests\' own database, both from .env.local)'

/** The run, after the entry has found the two connections. Returns the exit code; refusals throw before anything is read. */
export async function runShippingCopy(
  args: readonly string[],
  env: { source?: string; target?: string },
  log: (line: string) => void,
  build: (env: { source: string; target: string }) => ShippingCopyDeps,
): Promise<number> {
  const known = ['--apply', '--production', '--e2e', '--host']
  if (args.some((a, i) => !known.includes(a) && args[i - 1] !== '--host')) throw new RunnerError(USAGE)
  const apply = args.includes('--apply')
  const e2e = args.includes('--e2e')
  if (e2e && args.includes('--production')) throw new RunnerError('--e2e and --production together. Nothing read. Pick one.')
  if (!e2e && !args.includes('--production')) throw new RunnerError('The target is production or a branch of it: add --production (or --e2e for the tests\' database). Nothing read.')
  if (!env.source) throw new RunnerError('SOURCE_DATABASE_URL is missing. Nothing read.')
  if (!env.target) throw new RunnerError('DATABASE_URL is missing. Nothing read.')
  const sourceLabel = hostLabelOf(env.source)
  const targetLabel = hostLabelOf(env.target)
  if (!sourceLabel) throw new RunnerError('SOURCE_DATABASE_URL cannot be read. Nothing read.')
  if (!targetLabel) throw new RunnerError('DATABASE_URL cannot be read. Nothing read.')
  log(`Source: ${sourceLabel}`)
  log(`Target: ${targetLabel}`)
  log(apply ? 'APPLY: this run writes to the target.' : 'Dry run, nothing will be written.')
  if (sourceLabel === targetLabel || env.source === env.target) throw new RunnerError('The source and the target are the same database. Nothing read.')
  requireHostForApply(args, targetLabel)
  const deps = build({ source: env.source, target: env.target })

  let plan: ShippingCopyPlan
  try {
    const [from, to] = await Promise.all([deps.source.read(), deps.target.read()])
    plan = planShippingCopy(from, to)
  } catch (error) {
    log(safeErrorLine(error, 'The databases could not be read'))
    return 1
  }
  for (const line of summaryLines(plan)) log(line)
  const statements = statementsFor(plan)
  const again = `${e2e ? '--e2e' : '--production'} --apply --host ${targetLabel}`
  if (!apply) {
    log(statements.length > 0 ? `Dry run: nothing was written. Add ${again} to write.` : 'Dry run: nothing left to copy.')
    return 0
  }
  if (statements.length === 0) {
    log('Nothing to write.')
    return 0
  }
  let counts: number[]
  try {
    counts = await deps.write(statements)
  } catch (error) {
    const changed = guardedProductOf(error)
    if (changed !== null) {
      log(`Product ${changed} changed on the target while this ran. Nothing was written: the batch rolled back.`)
      log('Next: run the same command without --apply. It shows that product as set on the target, left alone, and what is still to copy.')
      return 1
    }
    log(safeErrorLine(error, 'The batch failed'))
    log('The batch is one transaction, so most likely nothing was written. But if the database committed and its answer was lost, all of it was.')
    log('Next: run the same command without --apply. It shows what is already the same. Then --apply again writes only what is still empty.')
    return 1
  }
  const landed = (kind: Statement['kind']) => statements.reduce((n, st, i) => (st.kind === kind ? n + (counts[i] ?? 0) : n), 0)
  const planned = statements.filter((st) => st.kind !== 'guard').length
  const wrote = landed('product') + landed('variant') + landed('photo') + landed('setting')
  log(`Wrote ${some(landed('product'), 'product')}, ${some(landed('variant'), 'variant')}, ${some(landed('photo'), 'photo')}, ${some(landed('setting'), 'setting')}.`)
  if (wrote < planned) log('Some rows were already filled when the batch ran (changed since the plan) and were left as they were: a product or variant only with the very value planned (its guard checked it), a photo or a setting with any. Run the dry run again to see.')
  return 0
}
