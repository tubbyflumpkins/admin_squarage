import { planBuildTasks } from '@/orders/buildTasks'
import { numbersFor } from '@/orders/numbers'
import { orderStatus } from '@/orders/rules'
import { colourNameOf, groupSales, mapSaleGroup, paidLinesOf, typedDayOf, type NewLegacyOrder, type OldSale } from './sales'

// Invented sales: no row here is a real customer's.
const sale: OldSale = {
  id: 'sale-1',
  name: 'Ada Lovelace',
  productName: 'Chuck',
  collectionName: 'Tiled',
  colorName: 'Green',
  revenueCents: 85000,
  placedAt: '2025-07-11T19:00:00.000Z',
  createdAt: '2025-08-20T01:10:00.000Z',
  deliveryMethod: 'local',
  channelName: 'Flea',
  status: 'fulfilled',
  notes: null,
  subtasks: [],
}
const opts = { leadDays: 30, buildOwnerId: 'u-builder' }

function order(result: ReturnType<typeof mapSaleGroup>): NewLegacyOrder {
  if (!('order' in result)) throw new Error(`skipped: ${result.skip}`)
  return result.order
}

/** The order as planBuildTasks reads it, each line with its task as the mapper made it. */
function asBuildOrder(made: NewLegacyOrder) {
  return {
    paid: made.order.paidDay !== null,
    cancelled: made.order.cancelledAt !== null,
    dueDay: made.order.dueDay,
    items: made.items.map((item) => {
      const task = made.tasks.find((t) => t.id === item.taskId)
      return { id: item.id, title: item.title, quantity: item.quantity, fromStock: item.fromStock, state: item.state, taskId: item.taskId, taskOpen: task ? !task.completed : null }
    }),
  }
}

test('the typed day is the UTC date: midnight UTC and local noon are both that day', () => {
  expect(typedDayOf('2025-07-11T00:00:00Z')).toBe('2025-07-11')
  expect(typedDayOf('2025-07-11T19:00:00Z')).toBe('2025-07-11')
  expect(typedDayOf('2026-12-05T20:00:00.000Z')).toBe('2026-12-05')
  expect(typedDayOf('soon')).toBeNull()
  expect(order(mapSaleGroup([{ ...sale, placedAt: '2025-07-11T00:00:00Z' }], opts)).order.placedDay).toBe('2025-07-11')
  expect(order(mapSaleGroup([{ ...sale, placedAt: '2025-07-11T19:00:00Z' }], opts)).order.placedDay).toBe('2025-07-11')
})

test('fulfilled: paid on the typed day with no way named, due a lead time later, every line delivered, no tasks', () => {
  const made = order(mapSaleGroup([sale], opts))
  expect(made.order).toMatchObject({ placedDay: '2025-07-11', paidDay: '2025-07-11', paidVia: null, dueDay: '2025-08-10', cancelledAt: null })
  expect(made.items.map((i) => [i.state, i.taskId])).toEqual([['delivered', null]])
  expect(made.tasks).toEqual([])
  expect(orderStatus({ ...made.order, cancelled: false, paymentPendingAt: null, stripePaidCents: null, refundedCents: null, items: made.items })).toBe('delivered')
  expect(order(mapSaleGroup([sale], { ...opts, leadDays: 7 })).order.dueDay).toBe('2025-07-18')
})

test('dead: not paid, no due day, cancelled at noon UTC of the typed day, lines to build, no tasks, never revenue', () => {
  const made = order(mapSaleGroup([{ ...sale, status: 'dead', placedAt: '2025-07-21T00:00:00.000Z' }], opts))
  expect(made.order).toMatchObject({ placedDay: '2025-07-21', paidDay: null, paidVia: null, dueDay: null, cancelledAt: '2025-07-21T12:00:00.000Z' })
  expect(made.items.map((i) => [i.state, i.taskId])).toEqual([['to_build', null]])
  expect(made.tasks).toEqual([])
  expect(paidLinesOf([made])).toEqual([])
})

test('in progress and not started: paid, due a lead time later, building or to build, one open build task per line for the build owner', () => {
  const building = order(mapSaleGroup([{ ...sale, status: 'in_progress', placedAt: '2026-12-05T20:00:00.000Z' }], opts))
  expect(building.order).toMatchObject({ paidDay: '2026-12-05', paidVia: null, dueDay: '2027-01-04', cancelledAt: null })
  expect(building.items.map((i) => i.state)).toEqual(['building'])
  expect(building.tasks).toEqual([{ id: building.items[0].taskId, title: 'Build Chuck, Green', ownerId: 'u-builder', dueDay: '2027-01-04', completed: false, itemId: building.items[0].id }])

  const waiting = order(mapSaleGroup([{ ...sale, status: 'not_started' }], { ...opts, buildOwnerId: null }))
  expect(waiting.items.map((i) => i.state)).toEqual(['to_build'])
  expect(waiting.tasks).toMatchObject([{ title: 'Build Chuck, Green', ownerId: null, dueDay: '2025-08-10', completed: false, itemId: waiting.items[0].id }])
})

test('what is written is already what the build-task rule wants, whatever the status', () => {
  for (const status of ['fulfilled', 'dead', 'in_progress', 'not_started']) {
    const made = order(mapSaleGroup([{ ...sale, status }, { ...sale, id: 'sale-2', status, productName: 'Harper', colorName: null }], opts))
    expect(planBuildTasks(asBuildOrder(made)), status).toEqual({ create: [], remove: [] })
  }
})

test('an open sale: each subtask is a to-do in the project, finished if it was, with nobody and no day; the notes stay the notes', () => {
  const made = order(
    mapSaleGroup([{ ...sale, status: 'in_progress', notes: 'Wants it oiled', subtasks: [{ text: ' Cut the top ', completed: true }, { text: 'Order legs', completed: false }, { text: '  ', completed: false }] }], opts),
  )
  expect(made.tasks.slice(1)).toMatchObject([
    { title: 'Cut the top', ownerId: null, dueDay: null, completed: true, itemId: null },
    { title: 'Order legs', ownerId: null, dueDay: null, completed: false, itemId: null },
  ])
  expect(made.tasks).toHaveLength(3)
  expect(made.project.notes).toBe('Wants it oiled')
  // A subtask's to-do is no line's build task
  expect(made.items.map((i) => i.taskId)).toEqual([made.tasks[0].id])
})

test('a fulfilled or dead sale: the subtasks go under its own notes as lines', () => {
  const subtasks = [{ text: 'Cut the top', completed: true }, { text: 'Order legs', completed: false }]
  expect(order(mapSaleGroup([{ ...sale, notes: 'Wants it oiled', subtasks }], opts)).project.notes).toBe('Wants it oiled\n\n[x] Cut the top\n[ ] Order legs')
  const dead = order(mapSaleGroup([{ ...sale, status: 'dead', subtasks }], opts))
  expect(dead.project.notes).toBe('[x] Cut the top\n[ ] Order legs')
  expect(dead.tasks).toEqual([])
  expect(order(mapSaleGroup([sale], opts)).project.notes).toBe('')
})

test('a line: the product and its colour, the collection, one of it at the sale\'s amount, the sale\'s id', () => {
  const made = order(mapSaleGroup([sale], opts))
  expect(made.items).toMatchObject([
    { orderId: made.order.id, position: 0, title: 'Chuck, Green', collection: 'Tiled', quantity: 1, unitCents: 85000, fromStock: false, legacySaleId: 'sale-1' },
  ])
  expect(order(mapSaleGroup([{ ...sale, colorName: null }], opts)).items[0].title).toBe('Chuck')
  expect(order(mapSaleGroup([{ ...sale, collectionName: null }], opts)).items[0].collection).toBe('')
  expect(order(mapSaleGroup([{ ...sale, revenueCents: null }], opts)).items[0].unitCents).toBe(0)
})

test('the order: legacy, the first sale\'s id, the name trimmed, no email or address, no shipping or tax, the channel or none, its own project', () => {
  const made = order(mapSaleGroup([{ ...sale, name: '  Ada Lovelace ' }], opts))
  expect(made.order).toMatchObject({
    source: 'legacy', legacySaleId: 'sale-1', customerName: 'Ada Lovelace', customerEmail: '', address: '', shippingCents: 0, taxCents: 0, channel: 'Flea',
    projectId: made.project.id, createdAt: '2025-08-20T01:10:00.000Z', updatedAt: '2025-08-20T01:10:00.000Z',
  })
  expect(order(mapSaleGroup([{ ...sale, channelName: null }], opts)).order.channel).toBe('')
  // Every id is new and its own
  const ids = [made.order.id, made.project.id, ...made.items.map((i) => i.id)]
  expect(new Set(ids).size).toBe(ids.length)
})

test('delivery: shipping stays, local is local delivery, anything else skips the group, naming it', () => {
  expect(order(mapSaleGroup([{ ...sale, deliveryMethod: 'shipping' }], opts)).order.delivery).toBe('shipping')
  expect(order(mapSaleGroup([sale], opts)).order.delivery).toBe('local_delivery')
  expect(mapSaleGroup([{ ...sale, deliveryMethod: 'drone' }], opts)).toEqual({ skip: 'delivery method "drone"' })
})

test('a status outside the four skips the group, naming it', () => {
  expect(mapSaleGroup([{ ...sale, status: 'shipped' }], opts)).toEqual({ skip: 'status "shipped"' })
})

test('what an order cannot hold is skipped, never guessed: no name, no product, an unreadable day, an amount below zero', () => {
  expect(mapSaleGroup([{ ...sale, name: '  ' }], opts)).toEqual({ skip: 'no name' })
  expect(mapSaleGroup([sale, { ...sale, id: 'sale-2', productName: null }], opts)).toEqual({ skip: 'no product on sale-2' })
  expect(mapSaleGroup([{ ...sale, placedAt: 'soon' }], opts)).toEqual({ skip: 'unreadable placement date' })
  expect(mapSaleGroup([{ ...sale, createdAt: '' }], opts)).toEqual({ skip: 'unreadable created time' })
  expect(mapSaleGroup([{ ...sale, revenueCents: -100 }], opts)).toEqual({ skip: 'an amount an order cannot hold on sale-1' })
  expect(mapSaleGroup([{ ...sale, revenueCents: 1_000_000_000 }], opts)).toEqual({ skip: 'an amount an order cannot hold on sale-1' })
})

test('a two-sale group is one order with two lines, in the order they were typed', () => {
  const second = { ...sale, id: 'sale-2', productName: 'Harper', colorName: null, revenueCents: 45000, createdAt: '2025-08-20T01:12:00.000Z', notes: 'Second note' }
  const made = order(mapSaleGroup([{ ...sale, notes: 'First note' }, second], opts))
  expect(made.order.legacySaleId).toBe('sale-1')
  expect(made.items.map((i) => [i.position, i.title, i.unitCents, i.legacySaleId, i.orderId === made.order.id])).toEqual([
    [0, 'Chuck, Green', 85000, 'sale-1', true],
    [1, 'Harper', 45000, 'sale-2', true],
  ])
  expect(made.project.notes).toBe('First note\n\nSecond note')
})

test('groupSales: the same name (trimmed, any case), typed day, status, delivery and channel are one group', () => {
  const again = { ...sale, id: 'sale-2', name: ' ada LOVELACE', placedAt: '2025-07-11T00:00:00.000Z', createdAt: '2025-08-20T01:12:00.000Z' }
  expect(groupSales([sale, again]).map((g) => g.map((s) => s.id))).toEqual([['sale-1', 'sale-2']])
  for (const other of [{ name: 'Ada L.' }, { placedAt: '2025-07-12T00:00:00.000Z' }, { status: 'dead' }, { deliveryMethod: 'shipping' }, { channelName: 'Personal' }, { channelName: null }]) {
    expect(groupSales([sale, { ...again, ...other }]), JSON.stringify(Object.keys(other))).toHaveLength(2)
  }
})

test('groupSales: groups by typed day, then by the earliest time one of theirs was typed in; a group\'s sales oldest first', () => {
  const sales = [
    { ...sale, id: 'late-day', name: 'Cy', placedAt: '2025-07-12T00:00:00.000Z', createdAt: '2025-08-01T00:00:00.000Z' },
    { ...sale, id: 'b-2', name: 'Bo', createdAt: '2025-08-20T01:30:00.000Z' },
    { ...sale, id: 'a-1', name: 'Ada', createdAt: '2025-08-20T01:20:00.000Z' },
    { ...sale, id: 'b-1', name: 'Bo', createdAt: '2025-08-20T01:10:00.000Z' },
  ]
  expect(groupSales(sales).map((g) => g.map((s) => s.id))).toEqual([['b-1', 'b-2'], ['a-1'], ['late-day']])
})

test('colourNameOf: the name the collection gives the sale\'s hex, whatever its case; none when it has no such colour', () => {
  const colours = [{ value: '#00FF00', name: 'Green' }, { value: '#8b5a2b', name: 'Walnut' }]
  expect(colourNameOf(colours, '#00ff00')).toBe('Green')
  expect(colourNameOf(colours, '#8B5A2B')).toBe('Walnut')
  expect(colourNameOf(colours, '#123456')).toBeNull()
  expect(colourNameOf(colours, null)).toBeNull()
  expect(colourNameOf(null, '#00ff00')).toBeNull()
  expect(colourNameOf([{ value: '#00ff00', name: '  ' }, 'junk'], '#00ff00')).toBeNull()
})

test('paidLinesOf is what Numbers counts: the lines of paid orders that are not cancelled, in the month they were paid', () => {
  const made = [
    order(mapSaleGroup([sale, { ...sale, id: 'sale-2', productName: 'Harper', collectionName: 'Warped', revenueCents: 45000 }], opts)),
    order(mapSaleGroup([{ ...sale, id: 'sale-3', status: 'dead', revenueCents: 50000 }], opts)),
    order(mapSaleGroup([{ ...sale, id: 'sale-4', status: 'in_progress', placedAt: '2026-12-05T20:00:00.000Z', revenueCents: 75000, channelName: null }], opts)),
  ]
  const lines = paidLinesOf(made)
  expect(lines).toEqual([
    { paidDay: '2025-07-11', collection: 'Tiled', channel: 'Flea', cents: 85000, orderId: made[0].order.id },
    { paidDay: '2025-07-11', collection: 'Warped', channel: 'Flea', cents: 45000, orderId: made[0].order.id },
    { paidDay: '2026-12-05', collection: 'Tiled', channel: '', cents: 75000, orderId: made[2].order.id },
  ])
  expect(numbersFor(2025, lines, [])).toMatchObject({ revenueCents: 130000, orders: 1 })
  expect(numbersFor(2025, lines, []).months[6].revenueCents).toBe(130000)
  expect(numbersFor(2026, lines, []).months[11].revenueCents).toBe(75000)
})
