import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { STRIPE_FILE, stripeImportProblems, stripeImportProblemsIn } from './stripeImports'

const ROOT = join(__dirname, '..')

test('in this repo only src/payments/stripe.ts uses Stripe’s SDK, by its default import', () => {
  expect(stripeImportProblemsIn(ROOT)).toEqual([])
  expect(stripeImportProblems(STRIPE_FILE, "import Stripe from 'stripe'")).toEqual([])
})

describe('a temporary repo', () => {
  let root: string
  const put = (path: string, source: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), source)
  }
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'stripe-imports-'))
    put(STRIPE_FILE, "import Stripe from 'stripe'\nexport const s = Stripe")
    put('scripts/fine.ts', "export const words = \"import Stripe from 'stripe'\"")
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  test('with only stripe.ts using it: no problem', () => {
    expect(stripeImportProblemsIn(root)).toEqual([])
  })

  test('a file elsewhere importing stripe is found, by path and line', () => {
    put('src/orders/pay.ts', "import { z } from 'zod'\nimport Stripe from 'stripe'\n")
    put('scripts/refund.ts', "const stripe = require('stripe')\n")
    expect(stripeImportProblemsIn(root)).toEqual([
      { path: 'src/orders/pay.ts', line: 2, what: 'imports stripe' },
      { path: 'scripts/refund.ts', line: 1, what: 'requires stripe at run time' },
    ])
  })
})

test.each([
  ['a named import in stripe.ts', STRIPE_FILE, "import { Stripe } from 'stripe'"],
  ['a namespace import in stripe.ts', STRIPE_FILE, "import * as Stripe from 'stripe'"],
  ['a type-only default in stripe.ts', STRIPE_FILE, "import type Stripe from 'stripe'"],
  ['a side-effect import in stripe.ts', STRIPE_FILE, "import 'stripe'"],
  ['another entry in stripe.ts', STRIPE_FILE, "import Stripe from 'stripe/cjs/stripe.cjs.node.js'"],
  ['a dynamic import in stripe.ts', STRIPE_FILE, "const sdk = await import('stripe')"],
  ['a type import elsewhere', 'src/payments/actions.ts', "import type Stripe from 'stripe'"],
  ['an inline type elsewhere', 'src/payments/events.ts', "type E = import('stripe').Stripe.Event"],
  ['a re-export', 'src/payments/sdk.ts', "export { default } from 'stripe'"],
  ['import =', 'src/payments/x.ts', "import Stripe = require('stripe')"],
  ['Stripe.js anywhere', 'src/payments/PayPage.tsx', "import { loadStripe } from '@stripe/stripe-js'"],
  ['Stripe.js even in stripe.ts', STRIPE_FILE, "import { loadStripe } from '@stripe/stripe-js'"],
  ['a test importing it', 'src/payments/stripe.test.ts', "import Stripe from 'stripe'"],
])('refused: %s', (_, path, source) => {
  expect(stripeImportProblems(path, source)).not.toEqual([])
})

test('a comment or a string never counts, nor a package whose name only starts alike', () => {
  expect(stripeImportProblems('src/x.ts', "// import Stripe from 'stripe'\nconst words = \"require('stripe')\"")).toEqual([])
  expect(stripeImportProblems('src/x.ts', "import { x } from 'stripes'")).toEqual([])
})
