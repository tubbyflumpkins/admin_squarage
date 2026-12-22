/**
 * The body of `scripts/fill-shipping.ts`: a first shipping set-up on the copy, from what Shopify had. Shopify had a
 * weight for every variant and the size of the piece, never a box (it priced by weight alone), so this is a guess
 * the owner refines on each product's Shipping card: the piece plus 2 in a side, Shopify's weight, one box. The
 * owner's ruling of 2026-12-21: "good start on boxes, use that for now and I will refine later".
 *
 * What it fills, and only where nothing is set:
 * - A product the Shipping card has a whole suggestion for: exactly what the card opens with (`suggestionFor`).
 * - A product whose size the card cannot read but which is named in PIECES: the same rule, from the piece's size
 *   written here. The shoe rack by Size, one box for each size.
 * - Never a product in LEFT_UNSET (no size, or too big for a parcel: a freight price is the owner's).
 * - Settings `local_delivery` (10 miles, free: the site's published policy) and `shipping_handling` ($0), only
 *   where no row is. Never `ship_from`: the owner types it.
 *
 * Every value passes the app's own check (`checkSetup`) and is written by the app's own statements (`lockProduct`,
 * `writeSetup`), all in one batch that lands whole or not at all. A product that is set, or that someone sets
 * while this runs, is never written over.
 *
 * Only ever the copy (or, with `--e2e`, the tests' own database). A dry run unless `--apply --host <label>`.
 * Never printed: a connection, an id of a row it fills. Printed: the label, handles, boxes, counts.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { lockProduct } from '@/catalog/statements'
import { HANDLING_KEY, LOCAL_DELIVERY_KEY, SHIP_FROM_KEY, handlingSchema, localDeliverySchema, type Handling, type LocalDelivery } from '@/settings/shippingValues'
import type { ProductShipping } from '@/shipping/productShipping'
import { writeSetup } from '@/shipping/setupStatements'
import { boxInputOf, checkSetup, suggestionFor, type SetupPlan, type Suggestion } from '@/shipping/shippingSetup'
import { sameValue } from './copyShippingSetup'
import { RunnerError, hostLabelOf, requireHostForApply, safeErrorLine } from './migrations'

/**
 * The size of a piece whose size text the card cannot read, as a size it can ("A x B x C in"): the piece, never a
 * box. From Shopify's own size fields ("45L x 24H x 10D"; the shoe rack's three sizes). `by` names the option
 * the sizes belong to; the weights must line up with that option too, or nothing is filled.
 */
export type Piece = { size: string } | { by: string; sizes: Record<string, string> }
export const PIECES: Record<string, Piece> = {
  'wall-mounted-shelf': { size: '45 x 24 x 10 in' },
  'shoe-rack': { by: 'Size', sizes: { Small: '42 x 19 x 11 in', Medium: '42 x 26 x 11 in', Large: '42 x 34 x 11 in' } },
}

/** Never filled, and why: said in the run's lines. */
export const LEFT_UNSET: Record<string, string> = {
  'the-bookcase': "Too big for a parcel assembled (75 x 75 x 10 in). Flat-packed boxes or a freight price are the owner's to give.",
  'warped-corner-shelf': "Shopify has no size for it. Its box is the owner's to give.",
  'corner-shelf-full': "Shopify has no size for it, and assembled it is too big for a parcel. Flat-packed boxes or a freight price are the owner's to give.",
}

/** The settings filled where no row is: the site's published policy (free within 10 miles), and no handling. */
export const LOCAL_DELIVERY: LocalDelivery = { enabled: true, radiusMiles: 10, feeCents: 0 }
export const HANDLING: Handling = { cents: 0 }

/** The copy's database, by the first label of its host: its name and the eight characters Neon adds. Nothing else is ever written. */
export const isCopyLabel = (label: string): boolean => /^ep-falling-dream-[a-z0-9]{8}$/.test(label)

export type FillRows = {
  products: Array<{ id: string; handle: string; sizeText: string; optionNames: string[]; shipping: unknown }>
  variants: Array<{ id: string; productId: string; optionValues: string[]; weightLb: number | null; shipping: unknown }>
  /** Which of the three shipping settings have a row. */
  settings: string[]
}

/**
 * fill: written. same: it already holds exactly this. kept: it holds something else, left alone. left: one of
 * LEFT_UNSET. refused: nothing to fill it with that the app's check takes (`why` says).
 */
export type ProductOutcome = 'fill' | 'same' | 'kept' | 'left' | 'refused'
export type ProductLine = { id: string; handle: string; outcome: ProductOutcome; setup: SetupPlan | null; differByName: string | null; why: string | null }
export type SettingLine = { key: string; outcome: 'fill'; value: string } | { key: string; outcome: 'kept' } | { key: string; outcome: 'never'; set: boolean }
export type FillPlan = { products: ProductLine[]; settings: SettingLine[] }

const isSet = (value: unknown) => value !== null && value !== undefined

type Product = FillRows['products'][number]
type Variant = FillRows['variants'][number]

/** What the card would open with, with the piece's size from PIECES where the size text gives none; or why not. */
function suggested(product: Product, variants: Variant[]): Suggestion | string {
  const piece = PIECES[product.handle]
  const own = suggestionFor({ sizeText: product.sizeText, optionNames: product.optionNames, variants })
  if (piece === undefined) return own
  if ('size' in piece) return suggestionFor({ sizeText: piece.size, optionNames: product.optionNames, variants })
  const index = product.optionNames.indexOf(piece.by)
  if (index < 0 || own.differBy !== index) return `Its weights do not line up with ${piece.by}.`
  return {
    differBy: index,
    groups: own.groups.map((group) => {
      const mine = variants.filter((variant) => variant.optionValues[index] === group.value)
      return { value: group.value, box: suggestionFor({ sizeText: piece.sizes[group.value ?? ''] ?? '', optionNames: [], variants: mine }).groups[0].box }
    }),
  }
}

/** What each variant holds after a save of this set-up: its value's list, or nothing. */
const variantValue = (setup: SetupPlan, variant: Variant): ProductShipping | null =>
  setup.differBy === null ? null : (setup.groups.find((group) => group.value === variant.optionValues[setup.differBy!])?.shipping ?? null)

export function planFill(rows: FillRows): FillPlan {
  const products = [...rows.products]
    .sort((a, b) => a.handle.localeCompare(b.handle))
    .map((product): ProductLine => {
      const variants = rows.variants.filter((variant) => variant.productId === product.id)
      const line = (outcome: ProductOutcome, setup: SetupPlan | null = null, why: string | null = null): ProductLine => ({
        id: product.id,
        handle: product.handle,
        outcome,
        setup,
        differByName: setup !== null && setup.differBy !== null ? (product.optionNames[setup.differBy] ?? null) : null,
        why,
      })
      const held = isSet(product.shipping) || variants.some((variant) => isSet(variant.shipping))
      // What this would fill it with, or why it would not
      const fill = ((): SetupPlan | string => {
        if (LEFT_UNSET[product.handle] !== undefined) return LEFT_UNSET[product.handle]
        if (variants.length === 0) return 'It has no variant.'
        const start = suggested(product, variants)
        if (typeof start === 'string') return start
        const checked = checkSetup({ kind: 'parcel', differBy: start.differBy, groups: start.groups.map((group) => ({ value: group.value, boxes: [boxInputOf(group.box)] })) })
        return checked.ok ? checked.plan : [...new Set(Object.values(checked.fields))].join(' ')
      })()
      if (held) {
        // Set already: never written. "same" only says the fill is what it holds
        const same = typeof fill !== 'string' && sameValue(product.shipping ?? null, fill.product) && variants.every((variant) => sameValue(variant.shipping ?? null, variantValue(fill, variant)))
        return same ? line('same', fill) : line('kept')
      }
      if (typeof fill !== 'string') return line('fill', fill)
      return line(LEFT_UNSET[product.handle] !== undefined ? 'left' : 'refused', null, fill)
    })

  const has = (key: string) => rows.settings.includes(key)
  const settings: SettingLine[] = [
    has(LOCAL_DELIVERY_KEY) ? { key: LOCAL_DELIVERY_KEY, outcome: 'kept' } : { key: LOCAL_DELIVERY_KEY, outcome: 'fill', value: JSON.stringify(localDeliverySchema.parse(LOCAL_DELIVERY)) },
    has(HANDLING_KEY) ? { key: HANDLING_KEY, outcome: 'kept' } : { key: HANDLING_KEY, outcome: 'fill', value: JSON.stringify(handlingSchema.parse(HANDLING)) },
    { key: SHIP_FROM_KEY, outcome: 'never', set: has(SHIP_FROM_KEY) },
  ]
  return { products, settings }
}

const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const dollars = (cents: number) => `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`

function boxesOf(shipping: ProductShipping): string {
  if (shipping.kind !== 'parcel') return `freight, ${dollars(shipping.priceCents)}`
  return shipping.boxes.map((box) => `${box.lengthIn} × ${box.widthIn} × ${box.heightIn} in, ${box.weightLb} lb`).join(' and ')
}

function setupWords(line: ProductLine): string {
  const setup = line.setup!
  if (setup.differBy === null) return setup.product.kind === 'parcel' ? `${some(setup.product.boxes.length, 'box', 'boxes')}, ${boxesOf(setup.product)}` : boxesOf(setup.product)
  return `boxes differ by ${line.differByName ?? 'an option'}: ${setup.groups.map((group) => `${group.value} ${boxesOf(group.shipping)}`).join('; ')}`
}

const SETTING_WORDS: Record<string, string> = {
  [LOCAL_DELIVERY_KEY]: `fill (${LOCAL_DELIVERY.enabled ? 'on' : 'off'}, ${LOCAL_DELIVERY.radiusMiles} miles, ${dollars(LOCAL_DELIVERY.feeCents)})`,
  [HANDLING_KEY]: `fill (${dollars(HANDLING.cents)})`,
}

/** What the run prints: handles, boxes, why a product is left, the settings, counts. Never an id of a row it fills. */
export function summaryLines(plan: FillPlan): string[] {
  const lines = ['Products:']
  for (const line of plan.products) {
    const words =
      line.outcome === 'fill'
        ? `fill, ${setupWords(line)}`
        : line.outcome === 'same'
          ? `already holds this fill (${setupWords(line)})`
          : line.outcome === 'kept'
            ? 'set already, left alone'
            : line.outcome === 'left'
              ? `left not set. ${line.why}`
              : `NOT filled. ${line.why}`
    lines.push(`  ${line.handle}: ${words}`)
  }
  lines.push('Settings:')
  for (const setting of plan.settings) {
    const words = setting.outcome === 'fill' ? SETTING_WORDS[setting.key] : setting.outcome === 'kept' ? 'set already, left alone' : `never written here (the owner types it in Settings); ${setting.set ? 'set' : 'NOT set yet'}`
    lines.push(`  ${setting.key}: ${words}`)
  }
  lines.push(`To write: ${some(plan.products.filter((line) => line.outcome === 'fill').length, 'product')}, ${some(plan.settings.filter((setting) => setting.outcome === 'fill').length, 'setting')}.`)
  return lines
}

/**
 * lock, write: the app's own (`lockProduct`, `writeSetup`). unset, landed: this run's guards around them.
 * setting: one row, only where none is.
 */
export type Statement = { text: string; params: unknown[]; kind: 'lock' | 'unset' | 'write' | 'landed' | 'setting' }

/**
 * The text a guard fails with, then the product's id: the run reads that id out of the database's error and
 * nothing else of it. A guard fails by casting this text to an integer, the one way plain SQL can stop a
 * non-interactive batch with words of its own (as `scripts/copyShippingSetup.ts` does).
 */
export const GUARD_MARK = 'fill-shipping: changed during the run:'

const dialect = new PgDialect()
const plain = (statement: SQL, kind: Statement['kind']): Statement => {
  const query = dialect.sqlToQuery(statement)
  return { text: query.sql, params: query.params, kind }
}

// clock_timestamp() is volatile: without it Postgres folds the constant cast while planning and the guard would
// fail every batch, met or not. It adds an empty string.
const FAIL = `select ('${GUARD_MARK} ' || $1::text || substr(clock_timestamp()::text, 1, 0))::int`

/**
 * For each product: its row locked (the app's own lock, so a Shipping card's save takes its turn), a guard that
 * stops the batch if anything is set on it by now, the app's own write, and a guard that stops the batch unless
 * the product and every one of its variants now hold exactly the plan. Then the settings. One transaction: all of
 * it lands, or none.
 */
export function statementsFor(plan: FillPlan): Statement[] {
  const perProduct = plan.products
    .filter((line) => line.outcome === 'fill')
    .flatMap((line): Statement[] => {
      const setup = line.setup!
      return [
        plain(lockProduct(line.id), 'lock'),
        {
          kind: 'unset',
          text: `${FAIL}
          where (select shipping from catalog_products where id = $1) is not null
             or exists (select 1 from catalog_variants v where v.product_id = $1 and v.shipping is not null)`,
          params: [line.id],
        },
        plain(writeSetup(line.id, setup), 'write'),
        {
          kind: 'landed',
          text: `${FAIL}
          where (select shipping from catalog_products where id = $1) is distinct from $2::jsonb
             or exists (select 1 from catalog_variants v where v.product_id = $1
               and v.shipping is distinct from (select g.shipping from jsonb_to_recordset($3::jsonb) as g(value text, shipping jsonb) where g.value = (v.option_values ->> $4::int) limit 1))`,
          params: [line.id, JSON.stringify(setup.product), JSON.stringify(setup.groups), setup.differBy],
        },
      ]
    })
  const settings = plan.settings.flatMap((setting): Statement[] =>
    setting.outcome === 'fill' ? [{ kind: 'setting', text: 'insert into settings (key, value) values ($1, $2) on conflict (key) do nothing returning key', params: [setting.key, setting.value] }] : [],
  )
  return [...perProduct, ...settings]
}

/** The product id a guard's failure names, read from the error's own message with nothing else of it; null when it is not a guard's. */
export function guardedProductOf(error: unknown): string | null {
  const message = error instanceof Error ? error.message : ''
  const at = message.indexOf(GUARD_MARK)
  if (at < 0) return null
  const id = /^ ([A-Za-z0-9_:.-]{1,255})"/.exec(message.slice(at + GUARD_MARK.length))
  return id ? id[1] : null
}

export type FillDeps = {
  read: () => Promise<FillRows>
  /** Every statement in one non-interactive transaction; answers how many rows each returned. */
  write: (statements: Statement[]) => Promise<number[]>
}

const USAGE =
  'Usage: npx tsx scripts/fill-shipping.ts [--apply --host <label>]          (the copy, read from .env.local)\n' +
  "   or: npx tsx scripts/fill-shipping.ts --e2e [--apply --host <label>]    (the tests' own database)"

/**
 * The run, after the entry has found the connections: `copy` is DATABASE_URL of .env.local, `e2e` the tests'
 * database (already checked by `e2eDatabaseUrl`), `given` whether a DATABASE_URL came with the command. Returns
 * the exit code; refusals throw before anything is read.
 */
export async function runFill(
  args: readonly string[],
  env: { copy?: string; e2e?: string; given?: boolean },
  log: (line: string) => void,
  build: (url: string) => FillDeps,
): Promise<number> {
  const known = ['--apply', '--e2e', '--host']
  if (args.some((a, i) => !known.includes(a) && args[i - 1] !== '--host')) throw new RunnerError(USAGE)
  const apply = args.includes('--apply')
  const e2e = args.includes('--e2e')
  // dotenv never overrides, so a connection given in the command would be taken over the file's: refuse it
  if (env.given) throw new RunnerError('Give no DATABASE_URL in the command: the connection is read from .env.local alone. Nothing read.')
  if (!env.copy) throw new RunnerError('DATABASE_URL is missing from .env.local. Nothing read.')
  const copyLabel = hostLabelOf(env.copy)
  if (!copyLabel) throw new RunnerError('DATABASE_URL cannot be read. Nothing read.')
  let url = env.copy
  let label = copyLabel
  if (e2e) {
    if (!env.e2e) throw new RunnerError("The tests' database is not set. Nothing read.")
    const e2eLabel = hostLabelOf(env.e2e)
    if (!e2eLabel) throw new RunnerError("The tests' database cannot be read. Nothing read.")
    if (e2eLabel === copyLabel || isCopyLabel(e2eLabel)) throw new RunnerError("--e2e is for the tests' database, and this is the copy. Nothing read.")
    url = env.e2e
    label = e2eLabel
  } else if (!isCopyLabel(copyLabel)) {
    // Production, a branch of it, anything a changed .env.local points at: never written, never read
    throw new RunnerError(`This is not the copy (${copyLabel}). Nothing read.`)
  }
  log(`Database: ${label} (${e2e ? "the tests' own" : 'the copy'})`)
  log(apply ? 'APPLY: this run writes to the database.' : 'Dry run, nothing will be written.')
  requireHostForApply(args, label)
  const deps = build(url)

  let plan: FillPlan
  try {
    plan = planFill(await deps.read())
  } catch (error) {
    log(safeErrorLine(error, 'The database could not be read'))
    return 1
  }
  for (const line of summaryLines(plan)) log(line)
  const statements = statementsFor(plan)
  if (!apply) {
    log(statements.length > 0 ? `Dry run: nothing was written. Add ${e2e ? '--e2e ' : ''}--apply --host ${label} to write.` : 'Dry run: nothing left to fill.')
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
      log(`Product ${changed} changed while this ran. Nothing was written: the batch rolled back.`)
      log('Next: run it again without --apply. It shows that product as set already, and what is still to fill.')
      return 1
    }
    log(safeErrorLine(error, 'The batch failed'))
    log('The batch is one transaction, so most likely nothing was written. Run it again without --apply to see what is set.')
    return 1
  }
  const landed = (kind: Statement['kind']) => statements.reduce((n, statement, i) => (statement.kind === kind ? n + (counts[i] ?? 0) : n), 0)
  log(`Wrote ${some(landed('write'), 'product')}, ${some(landed('setting'), 'setting')}.`)
  if (landed('setting') < statements.filter((statement) => statement.kind === 'setting').length) log('A setting had a row by the time the batch ran and was left as it was.')
  return 0
}
