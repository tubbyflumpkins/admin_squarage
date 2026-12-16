import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BROWSER_FILE, STRIPE_FILE, stripeImportProblems, stripeImportProblemsIn } from './stripeImports'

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
  ['Stripe.js pure anywhere else', 'src/payments/PayPage.tsx', "import { loadStripe } from '@stripe/stripe-js/pure'"],
  ['the React package anywhere else', 'src/app/pay/[token]/page.tsx', "import { EmbeddedCheckout } from '@stripe/react-stripe-js'"],
  ['a type from Stripe.js anywhere else', 'src/payments/view.ts', "import type { Stripe } from '@stripe/stripe-js'"],
  ['the form importing Stripe.js by value (it loads at once)', BROWSER_FILE, "import { loadStripe } from '@stripe/stripe-js'"],
  ['the form importing it for its side effect', BROWSER_FILE, "import '@stripe/stripe-js'"],
  ['the form importing another Stripe package', BROWSER_FILE, "import { x } from '@stripe/connect-js'"],
  ["the form importing Stripe's React package (no longer used)", BROWSER_FILE, "import { EmbeddedCheckout } from '@stripe/react-stripe-js'"],
  ['the form importing the server SDK', BROWSER_FILE, "import Stripe from 'stripe'"],
  ['the form used by another page', 'src/app/(office)/orders/page.tsx', "import PayForm from '@/payments/PayForm'"],
  ['the form used by PayPage', 'src/payments/PayPage.tsx', "import PayForm from './PayForm'"],
  ['the form imported at run time elsewhere', 'src/payments/view.ts', "const form = await import('./PayForm')"],
  ['the form re-exported by another module', 'src/payments/forms.ts', "export { default as PayForm } from './PayForm'"],
  ['the form re-exported whole', 'src/payments/forms.ts', "export * from '@/payments/PayForm'"],
  ['the form re-exported even by the pay page', 'src/app/pay/[token]/page.tsx', "export { default } from '@/payments/PayForm'"],
  ['Stripe.js even in stripe.ts', STRIPE_FILE, "import { loadStripe } from '@stripe/stripe-js'"],
  ['a test importing it', 'src/payments/stripe.test.ts', "import Stripe from 'stripe'"],
])('refused: %s', (_, path, source) => {
  expect(stripeImportProblems(path, source)).not.toEqual([])
})

test('the payment form may use the browser packages it needs, and only the pay page (and its test) may use it', () => {
  const form = "import type { Stripe } from '@stripe/stripe-js'\nimport { loadStripe } from '@stripe/stripe-js/pure'"
  expect(stripeImportProblems(BROWSER_FILE, form)).toEqual([])
  expect(stripeImportProblems('src/app/pay/[token]/page.tsx', "import PayForm from '@/payments/PayForm'")).toEqual([])
  expect(stripeImportProblems('src/payments/PayForm.test.tsx', "import PayForm, { fetchClientSecret } from './PayForm'")).toEqual([])
})

test('a comment or a string never counts, nor a package whose name only starts alike', () => {
  expect(stripeImportProblems('src/x.ts', "// import Stripe from 'stripe'\nconst words = \"require('stripe')\"")).toEqual([])
  expect(stripeImportProblems('src/x.ts', "import { x } from 'stripes'")).toEqual([])
})
