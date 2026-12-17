// @vitest-environment node
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { personTask } from '@/payments/statements'
import { orderDigits } from './order'
import { orderDigitsOf, projectNameOf } from './statements'

// An order's number is written "#0102" on every screen (orderNumber, ./order.ts). Three kinds of text are written
// by SQL and must read the same: a project's name, the webhook's to-dos for a person, and a paid checkout's. They
// share ONE copy of the padding, orderDigitsOf. Held equal to orderDigits on a real database by
// tests/e2e/order-steps.spec.ts ("an order's number is written the same by SQL and on a screen").

const dialect = new PgDialect()
const text = (statement: SQL) => dialect.sqlToQuery(statement).sql

/** lpad(text, greatest(4, length(text)), '0') as Postgres works it out, for a whole number. */
const lpadded = (number: number) => {
  const digits = String(number)
  return '0'.repeat(Math.max(4, digits.length) - digits.length) + digits
}

test('the padding in SQL is one expression: never shorter than the number, so a long number is not cut', () => {
  expect(text(orderDigitsOf('o'))).toBe("lpad(o.number::text, greatest(4, length(o.number::text)), '0')")
  expect(text(orderDigitsOf('saved'))).toBe("lpad(saved.number::text, greatest(4, length(saved.number::text)), '0')")
  for (const number of [1, 12, 102, 1042, 9999, 10000, 12345, 1234567]) expect(lpadded(number)).toBe(orderDigits(number))
})

test('the project name and a person\'s to-do write the number with it', () => {
  expect(text(projectNameOf('o'))).toBe(`'Order #' || ${text(orderDigitsOf('o'))} || ' · ' || o.customer_name`)
  const task = dialect.sqlToQuery(personTask('evt_1', { id: 'o1' }, 'refund', ['paid_twice'], { ownerId: null, today: '2026-12-17' }))
  expect(task.sql).toContain(`::text || ${text(orderDigitsOf('o'))}`)
  expect(task.params).toContain('Refund a Stripe payment: order #')
})
