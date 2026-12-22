import { render, screen } from '@testing-library/react'
import Card from './Card'
import Button from './Button'
import TextLink from './TextLink'
import Text from './Text'
import PersonChip from './PersonChip'
import PageHeader from './PageHeader'
import SectionLabel from './SectionLabel'
import DisplayDemo from './demos/DisplayDemo'
import Logo from './Logo'
import Wordmark, { WORDMARK_HEIGHT, WORDMARK_WIDTH } from './Wordmark'
import Notice from './Notice'
import IconButton from './IconButton'
import Divider from './Divider'
import Loading from './Loading'
import userEvent from '@testing-library/user-event'

afterEach(() => vi.restoreAllMocks())
// jsdom has no ResizeObserver; AnimatedLogo measures itself with one
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

test('Card with href links its title to the full page', () => { render(<Card title="To-do" href="/projects">x</Card>); expect(screen.getByRole('link', { name: 'To-do' })).toHaveAttribute('href', '/projects') })
test('Button with href is a link, without it a button', () => { render(<><Button href="/a">Go</Button><Button>Save</Button></>); expect(screen.getByRole('link', { name: 'Go' })).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button') })
test('Button external opens an https address in a new tab with rel noopener; anything else is a disabled button', () => { render(<><Button href="https://a.test/l.pdf" external>Print label</Button><Button href="javascript:alert(1)" external>Bad</Button></>); const link = screen.getByRole('link', { name: /Print label/ }); expect(link).toHaveAttribute('href', 'https://a.test/l.pdf'); expect(link).toHaveAttribute('target', '_blank'); expect(link).toHaveAttribute('rel', 'noopener noreferrer'); expect(screen.getByRole('button', { name: 'Bad' })).toBeDisabled() })
test('Button external, disabled or busy, is no live link', () => { render(<><Button href="https://a.test/l.pdf" external disabled>Off</Button><Button href="https://a.test/l.pdf" external busy>Working</Button></>); expect(screen.queryAllByRole('link')).toHaveLength(0); expect(screen.getByRole('button', { name: 'Off' })).toBeDisabled(); expect(screen.getByRole('button', { name: 'Working' })).toBeDisabled() })
test('Text breakAnywhere lets a long unbroken word wrap', () => { render(<Text breakAnywhere>1234567890123456789012</Text>); expect(screen.getByText('1234567890123456789012').className).toContain('overflow-wrap:anywhere') })
test('PersonChip shows Nobody for no owner', () => { render(<PersonChip name={null} />); expect(screen.getByText('Nobody')).toBeInTheDocument() })
test('PageHeader has the one h1', () => { render(<PageHeader title="Orders" />); expect(screen.getByRole('heading', { level: 1, name: 'Orders' })).toBeInTheDocument() })
test('DisplayDemo renders no h1 and logs no errors', () => { const err = vi.spyOn(console, 'error'); render(<DisplayDemo />); expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0); expect(err).not.toHaveBeenCalled() })
test('Card title rows are one height, with or without a sm action, so cards side by side line up', () => { render(<><Card title="To-do">x</Card><Card title="Links" action={<Button size="sm">Add link</Button>}>y</Card></>); for (const name of ['To-do', 'Links']) expect(screen.getByRole('heading', { level: 3, name }).parentElement!.className.split(/\s+/)).toContain('min-h-8'); expect(screen.getByRole('button', { name: 'Add link' }).className.split(/\s+/)).toContain('h-8') })
test('Card title is a level-3 heading', () => { render(<Card title="To-do">x</Card>); expect(screen.getByRole('heading', { level: 3, name: 'To-do' })).toBeInTheDocument() })
test('Card with an empty title draws no heading', () => { render(<Card title="">x</Card>); expect(screen.queryAllByRole('heading')).toHaveLength(0) })
test('PersonChip names the whole person to a screen reader', () => { render(<PersonChip name="Thomas Reed" />); expect(screen.getByText('Thomas Reed')).toBeInTheDocument(); expect(screen.getByText('Thomas')).toHaveAttribute('aria-hidden', 'true') })
test('SectionLabel is a level-2 heading', () => { render(<SectionLabel>Inputs</SectionLabel>); expect(screen.getByRole('heading', { level: 2, name: 'Inputs' })).toBeInTheDocument() })
test('A disabled danger button is drawn disabled', () => { render(<Button variant="danger" disabled>Delete</Button>); const b = screen.getByRole('button', { name: 'Delete' }); expect(b).toBeDisabled(); expect(b.className).toContain('disabled:text-gray-400') })
test('the danger button is the size of the others', () => { render(<><Button>Cancel</Button><Button variant="danger">Delete</Button><Button variant="primary">Save</Button></>); for (const name of ['Cancel', 'Delete', 'Save']) { const c = screen.getByRole('button', { name }).className.split(/\s+/); expect(c).toContain('py-2'); expect(c).toContain('text-sm'); expect(c).not.toContain('py-1'); expect(c).not.toContain('text-[13px]') } })
test('TextLink is a quiet link that turns green on hover, with the focus ring', () => { render(<><TextLink href="/done">Done (14)</TextLink><TextLink href="/x" tone="default">Plain</TextLink></>); const l = screen.getByRole('link', { name: 'Done (14)' }); expect(l).toHaveAttribute('href', '/done'); expect(l.className).toContain('text-squarage-black/60'); expect(l.className).toContain('hover:text-squarage-green'); expect(l.className).toContain('focus-visible:outline-squarage-green'); expect(screen.getByRole('link', { name: 'Plain' }).className).toContain('text-squarage-black ') })
test('TextLink external opens in a new tab with noopener noreferrer; an inside link does not', () => { render(<><TextLink href="https://example.com/a" external>Venue</TextLink><TextLink href="/done">Done</TextLink></>); const out = screen.getByRole('link', { name: 'Venue (opens in a new tab)' }); expect(out).toHaveAttribute('href', 'https://example.com/a'); expect(out).toHaveAttribute('target', '_blank'); expect(out).toHaveAttribute('rel', 'noopener noreferrer'); expect(out.className).toContain('hover:text-squarage-green'); expect(screen.getByRole('link', { name: 'Done' })).not.toHaveAttribute('target') })
test.each(['javascript:alert(1)', 'data:text/html,x'])('TextLink external with %j draws the words alone, no link', (href) => { render(<TextLink href={href} external>Venue</TextLink>); expect(screen.getByText('Venue')).toBeInTheDocument(); expect(screen.queryByRole('link')).toBeNull(); expect(document.querySelector('a')).toBeNull() })
test('TextLink external with a good address links it, and tells a screen reader it opens a new tab', () => { render(<TextLink href="https://example.com/a" external>Venue</TextLink>); const link = screen.getByRole('link', { name: 'Venue (opens in a new tab)' }); expect(link).toHaveAttribute('href', 'https://example.com/a'); expect(screen.getByText('(opens in a new tab)').className).toContain('sr-only') })
test('DisplayDemo shows an external TextLink', () => { render(<DisplayDemo />); expect(screen.getByRole('link', { name: 'An address outside the app (opens in a new tab)' })).toHaveAttribute('target', '_blank') })
test('Text numeric uses tabular figures', () => { render(<><Text numeric>$1,280.00</Text><Text>words</Text></>); expect(screen.getByText('$1,280.00').className).toContain('tabular-nums'); expect(screen.getByText('words').className).not.toContain('tabular-nums') })
test('DisplayDemo shows a TextLink', () => { render(<DisplayDemo />); expect(screen.getByRole('heading', { level: 2, name: 'Text link' })).toBeInTheDocument() })
test('Logo is labs\' logo and "Admin", read as "Squarage Admin"; still, the word shows at once', () => { render(<Logo instanceId="t" still />); expect(screen.getByRole('img', { name: 'Squarage' })).toBeInTheDocument(); expect(screen.getByText('Admin')).toHaveStyle({ opacity: '1' }); expect(screen.getByRole('img').parentElement).toHaveTextContent('Admin') })
test('Logo always says "Admin", as the bar has it, and the word is not hidden from a screen reader', () => { render(<Logo instanceId="t" still />); expect(screen.getByText('Admin')).not.toHaveAttribute('aria-hidden') })
test('Wordmark is labs\' Small logo: one picture named "Squarage Studio" once, outlines only (no text, no font), in the brand green', () => {
  const { container } = render(<Wordmark />)
  const picture = screen.getByRole('img', { name: 'Squarage Studio' })
  expect(picture.tagName.toLowerCase()).toBe('svg')
  expect(picture).toHaveAttribute('viewBox', `0 0 ${WORDMARK_WIDTH} ${WORDMARK_HEIGHT}`)
  expect([WORDMARK_WIDTH, WORDMARK_HEIGHT]).toEqual([8767.13, 868])
  // The name is said once: by the label, with no <title> and no text beside it
  expect(container.textContent).toBe('')
  expect(container.querySelector('title, text, tspan, image, use')).toBeNull()
  const paths = [...container.querySelectorAll('path')]
  expect(paths).toHaveLength(1)
  // Labs' outlines as labs joins them: fourteen glyphs' worth of closed shapes, fill rule nonzero
  expect(paths[0]).toHaveAttribute('fill-rule', 'nonzero')
  expect(paths[0].getAttribute('d')).toMatch(/^M329 139L329 139Q306 139 /)
  expect(paths[0].getAttribute('d')).toMatch(/^[MLQZ0-9 .-]+$/)
  expect(paths[0].getAttribute('d')!.length).toBe(13024)
  expect(picture.getAttribute('class')).toContain('fill-squarage-green')
})
test('Wordmark is never wider than its column: a width with a ceiling of the column, its height from its own shape', () => { render(<Wordmark />); const cls = screen.getByRole('img').getAttribute('class')!; expect(cls).toContain('max-w-full'); expect(cls).toContain('h-auto') })
test('DisplayDemo shows the logo with "Admin", and the small logo a customer sees', () => { render(<DisplayDemo />); expect(screen.getByRole('heading', { level: 2, name: 'Logo' })).toBeInTheDocument(); expect(screen.getAllByRole('img', { name: 'Squarage' })).toHaveLength(1); expect(screen.getAllByRole('img', { name: 'Squarage Studio' })).toHaveLength(1) })

test('Button sm is a size smaller, every variant one height per size', () => {
  render(<><Button>Cancel</Button><Button variant="primary">Save</Button><Button variant="danger">Delete</Button><Button size="sm">Edit</Button><Button size="sm" variant="primary">Add</Button><Button size="sm" variant="danger">Remove</Button></>)
  for (const name of ['Cancel', 'Save', 'Delete']) expect(screen.getByRole('button', { name }).className.split(/\s+/)).toContain('h-[38px]')
  for (const name of ['Edit', 'Add', 'Remove']) { const c = screen.getByRole('button', { name }).className.split(/\s+/); expect(c).toContain('h-8'); expect(c).toContain('text-[13px]'); expect(c).not.toContain('text-sm') }
})
test('a busy Button is disabled, marked busy, keeps its words for its width, and cannot be clicked', async () => {
  const onClick = vi.fn()
  render(<><Button variant="primary" busy onClick={onClick}>Save</Button><Button busy href="/a">Open</Button></>)
  const b = screen.getByRole('button', { name: 'Save' })
  expect(b).toBeDisabled()
  expect(b).toHaveAttribute('aria-busy', 'true')
  expect(b).toHaveTextContent('Save')
  await userEvent.click(b)
  expect(onClick).not.toHaveBeenCalled()
  expect(screen.queryByRole('link', { name: 'Open' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled()
})
test('a Button that is not busy is not marked busy', () => { render(<Button>Save</Button>); expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-busy') })

test('Notice: danger is an alert, ok a status, neutral neither', () => {
  render(<><Notice tone="danger">That did not save.</Notice><Notice tone="ok">Saved.</Notice><Notice tone="neutral">Two people can see this.</Notice></>)
  expect(screen.getByRole('alert')).toHaveTextContent('That did not save.')
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  expect(screen.getByRole('status')).toHaveTextContent('Saved.')
  expect(screen.getAllByRole('status')).toHaveLength(1)
  expect(screen.getByText('Two people can see this.')).not.toHaveAttribute('role')
})

test('IconButton is named by its label, draws its icon, and runs onClick', async () => {
  const onClick = vi.fn()
  render(<IconButton label="Next week" icon="right" onClick={onClick} />)
  const b = screen.getByRole('button', { name: 'Next week' })
  expect(b).toHaveAttribute('type', 'button')
  expect(b.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  expect(b.className).toContain('rounded-full')
  expect(b.className).toContain('focus-visible:outline-squarage-green')
  await userEvent.click(b)
  expect(onClick).toHaveBeenCalledTimes(1)
})
test('IconButton draws a different icon for each kind', () => {
  render(<>{(['left', 'right', 'plus', 'close', 'more'] as const).map((icon) => <IconButton key={icon} label={icon} icon={icon} />)}</>)
  const drawn = (['left', 'right', 'plus', 'close', 'more'] as const).map((icon) => screen.getByRole('button', { name: icon }).innerHTML)
  expect(new Set(drawn).size).toBe(5)
})
test('IconButton with href is a link; disabled it is a disabled button that cannot be clicked', async () => {
  const onClick = vi.fn()
  render(<><IconButton label="Back" icon="left" href="/calendar" /><IconButton label="Add" icon="plus" disabled onClick={onClick} /><IconButton label="Forward" icon="right" href="/x" disabled /></>)
  expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/calendar')
  const add = screen.getByRole('button', { name: 'Add' })
  expect(add).toBeDisabled()
  expect(add.className).toContain('disabled:cursor-not-allowed')
  await userEvent.click(add)
  expect(onClick).not.toHaveBeenCalled()
  expect(screen.queryByRole('link', { name: 'Forward' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Forward' })).toBeDisabled()
})

test('Divider is a thin gray line', () => { render(<Divider />); const hr = screen.getByRole('separator'); expect(hr.className).toContain('border-gray-200') })

test('Loading says Loading unless told otherwise, as a status', () => {
  render(<><Loading /><Loading label="Loading the week" /></>)
  const [a, b] = screen.getAllByRole('status')
  expect(a).toHaveTextContent(/^Loading$/)
  expect(b).toHaveTextContent('Loading the week')
})

test('DisplayDemo shows every new display part and Button state', () => {
  render(<DisplayDemo />)
  for (const name of ['Notice', 'Icon button', 'Divider', 'Loading']) expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument()
  expect(screen.getAllByRole('button', { busy: true }).length).toBeGreaterThan(0)
  expect(screen.getAllByRole('separator').length).toBeGreaterThan(0)
})
test('DisplayDemo shows Facts', () => { render(<DisplayDemo />); expect(screen.getByRole('heading', { level: 2, name: 'Facts' })).toBeInTheDocument() })
test('a still logo skips its animation in its layout effect, not while rendering: rendered to text on the server, nothing is marked', async () => {
  vi.resetModules()
  const { renderToString } = await import('react-dom/server')
  const fresh = await import('./AnimatedLogo')
  const FreshLogo = (await import('./Logo')).default
  renderToString(<FreshLogo instanceId="t" still />)
  expect(fresh.hasAnimatedThisPageLoad).toBe(false)
  render(<FreshLogo instanceId="t" still />)
  expect(fresh.hasAnimatedThisPageLoad).toBe(true)
})

test('a Button with download is a plain link that saves a file, not a page change', () => {
  render(<Button href="/emails/subscribers.csv" download="subscribers.csv">Export CSV</Button>)
  const link = screen.getByRole('link', { name: 'Export CSV' })
  expect(link).toHaveAttribute('href', '/emails/subscribers.csv')
  expect(link).toHaveAttribute('download', 'subscribers.csv')
})
