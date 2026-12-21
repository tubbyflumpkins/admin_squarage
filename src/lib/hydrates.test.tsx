import { hydrationProblems } from './hydrates'

// The check itself: it must catch a component that draws from its own clock or zone, or it proves nothing.

function ClockWhileDrawing({ at }: { at: number }) {
  // What the Shipping card's release notice did: other elements once the moment has passed
  return Date.now() >= at ? <button type="button">Release</button> : <span>Not yet</span>
}

function MachineZone({ at }: { at: string }) {
  return <p>{new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</p>
}

function FromProps({ day }: { day: string }) {
  return <p>{day}</p>
}

test('a component that reads the clock while drawing is caught: the server and the browser made different elements', async () => {
  const between = Date.parse('2026-12-11T00:00:00Z')
  const { problems } = await hydrationProblems(() => <ClockWhileDrawing at={between} />)
  expect(problems.join(' ')).toMatch(/[Hh]ydrat/)
})

test('a day written in the machine\'s own zone is caught: the two machines are on different days', async () => {
  const { html, problems } = await hydrationProblems(() => <MachineZone at="2026-12-10T23:59:00Z" />)
  expect(html).toContain('Dec 11')
  expect(problems.join(' ')).toMatch(/[Hh]ydrat/)
})

test('a component drawn from its props alone has no problem, and the clock and the zone are put back', async () => {
  const zone = process.env.TZ
  const { html, problems } = await hydrationProblems(() => <FromProps day="Dec 10" />)
  expect(html).toBe('<p>Dec 10</p>')
  expect(problems).toEqual([])
  expect(process.env.TZ).toBe(zone)
  expect(vi.isFakeTimers()).toBe(false)
})
