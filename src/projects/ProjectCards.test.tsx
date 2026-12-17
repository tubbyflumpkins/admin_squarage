import { render, screen, within } from '@testing-library/react'
import ProjectCards from './ProjectCards'

const today = '2026-12-17'

test('each open project is one card linking to it, with its coming events and its to-dos, an overdue one said in words', () => {
  render(
    <ProjectCards
      today={today}
      cards={[
        {
          id: 'a',
          name: 'Holiday pop-up',
          events: [{ id: 'e1', title: 'Load-in', day: '2026-12-18', time: '14:00' }],
          openTasks: 5,
          tasks: [
            { id: 't1', title: 'Order the plywood', dueDay: '2026-12-10', ownerName: 'Dylan Selden', overdue: true },
            { id: 't2', title: 'Print price cards', dueDay: null, ownerName: null, overdue: false },
          ],
        },
        { id: 'b', name: 'Shop shelves', events: [], openTasks: 0, tasks: [] },
      ]}
    />,
  )
  const links = screen.getAllByRole('link')
  expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
    ['Holiday pop-up', '/projects/a'],
    ['Shop shelves', '/projects/b'],
  ])
  const popUp = links[0].closest('section')!
  expect(within(popUp).getByText('Coming up')).toBeInTheDocument()
  expect(within(popUp).getByText('Tomorrow, 2pm')).toBeInTheDocument()
  expect(within(popUp).getByText('5 to-dos')).toBeInTheDocument()
  expect(within(popUp).getByText('Overdue, Dec 10 · Dylan')).toBeInTheDocument()
  expect(within(popUp).getByText('Print price cards')).toBeInTheDocument()
  expect(within(links[1].closest('section')!).getByText('Nothing coming up.')).toBeInTheDocument()
})

test('no open projects shows the empty state', () => {
  render(<ProjectCards today={today} cards={[]} />)
  expect(screen.getByText('No projects yet.')).toBeInTheDocument()
})
