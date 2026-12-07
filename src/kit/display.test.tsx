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

afterEach(() => vi.restoreAllMocks())
// jsdom has no ResizeObserver; AnimatedLogo measures itself with one
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

test('Card with href links its title to the full page', () => { render(<Card title="To-do" href="/projects">x</Card>); expect(screen.getByRole('link', { name: 'To-do' })).toHaveAttribute('href', '/projects') })
test('Button with href is a link, without it a button', () => { render(<><Button href="/a">Go</Button><Button>Save</Button></>); expect(screen.getByRole('link', { name: 'Go' })).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button') })
test('PersonChip shows Nobody for no owner', () => { render(<PersonChip name={null} />); expect(screen.getByText('Nobody')).toBeInTheDocument() })
test('PageHeader has the one h1', () => { render(<PageHeader title="Orders" />); expect(screen.getByRole('heading', { level: 1, name: 'Orders' })).toBeInTheDocument() })
test('DisplayDemo renders no h1 and logs no errors', () => { const err = vi.spyOn(console, 'error'); render(<DisplayDemo />); expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0); expect(err).not.toHaveBeenCalled() })
test('Card title is a level-3 heading', () => { render(<Card title="To-do">x</Card>); expect(screen.getByRole('heading', { level: 3, name: 'To-do' })).toBeInTheDocument() })
test('Card with an empty title draws no heading', () => { render(<Card title="">x</Card>); expect(screen.queryAllByRole('heading')).toHaveLength(0) })
test('PersonChip names the whole person to a screen reader', () => { render(<PersonChip name="Thomas Reed" />); expect(screen.getByText('Thomas Reed')).toBeInTheDocument(); expect(screen.getByText('Thomas')).toHaveAttribute('aria-hidden', 'true') })
test('SectionLabel is a level-2 heading', () => { render(<SectionLabel>Inputs</SectionLabel>); expect(screen.getByRole('heading', { level: 2, name: 'Inputs' })).toBeInTheDocument() })
test('A disabled danger button is drawn disabled', () => { render(<Button variant="danger" disabled>Delete</Button>); const b = screen.getByRole('button', { name: 'Delete' }); expect(b).toBeDisabled(); expect(b.className).toContain('disabled:text-gray-400') })
test('the danger button is the size of the others', () => { render(<><Button>Cancel</Button><Button variant="danger">Delete</Button><Button variant="primary">Save</Button></>); for (const name of ['Cancel', 'Delete', 'Save']) { const c = screen.getByRole('button', { name }).className.split(/\s+/); expect(c).toContain('py-2'); expect(c).toContain('text-sm'); expect(c).not.toContain('py-1'); expect(c).not.toContain('text-[13px]') } })
test('TextLink is a quiet link that turns green on hover, with the focus ring', () => { render(<><TextLink href="/done">Done (14)</TextLink><TextLink href="/x" tone="default">Plain</TextLink></>); const l = screen.getByRole('link', { name: 'Done (14)' }); expect(l).toHaveAttribute('href', '/done'); expect(l.className).toContain('text-squarage-black/60'); expect(l.className).toContain('hover:text-squarage-green'); expect(l.className).toContain('focus-visible:outline-squarage-green'); expect(screen.getByRole('link', { name: 'Plain' }).className).toContain('text-squarage-black ') })
test('Text numeric uses tabular figures', () => { render(<><Text numeric>$1,280.00</Text><Text>words</Text></>); expect(screen.getByText('$1,280.00').className).toContain('tabular-nums'); expect(screen.getByText('words').className).not.toContain('tabular-nums') })
test('DisplayDemo shows a TextLink', () => { render(<DisplayDemo />); expect(screen.getByRole('heading', { level: 2, name: 'Text link' })).toBeInTheDocument() })
test('Logo is labs\' logo and "Admin", read as "Squarage Admin"; still, the word shows at once', () => { render(<Logo instanceId="t" still />); expect(screen.getByRole('img', { name: 'Squarage' })).toBeInTheDocument(); expect(screen.getByText('Admin')).toHaveStyle({ opacity: '1' }); expect(screen.getByRole('img').parentElement).toHaveTextContent('Admin') })
test('DisplayDemo shows the logo', () => { render(<DisplayDemo />); expect(screen.getByRole('heading', { level: 2, name: 'Logo' })).toBeInTheDocument(); expect(screen.getByRole('img', { name: 'Squarage' })).toBeInTheDocument() })
