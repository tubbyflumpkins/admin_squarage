import { otherToDos } from './todos'

const items = [{ taskId: 't-build-1' }, { taskId: null }, { taskId: 't-build-2' }]

test('a line\'s build task is not said: only the other open to-dos of the order\'s project, by title', () => {
  expect(otherToDos(items, [{ id: 't-build-1', title: 'Build Chuck' }, { id: 't-build-2', title: 'Build 4 × Mateo chair' }])).toEqual({ titles: [], stripe: false })
  expect(otherToDos(items, [{ id: 't-build-1', title: 'Build Chuck' }, { id: 't9', title: 'Call about the finish' }])).toEqual({ titles: ['Call about the finish'], stripe: false })
})

test('a to-do Stripe\'s webhook added for a person is marked as Stripe\'s', () => {
  for (const title of ['Refund a Stripe payment: order #12', 'A bank payment failed: order #12', 'Stripe dispute: order #12']) {
    expect(otherToDos(items, [{ id: 't9', title }, { id: 't8', title: 'Call about the finish' }])).toEqual({ titles: [title, 'Call about the finish'], stripe: true })
  }
})

test('an order with no lines and no to-dos has none', () => {
  expect(otherToDos([], [])).toEqual({ titles: [], stripe: false })
})
