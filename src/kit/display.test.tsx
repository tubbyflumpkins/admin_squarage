import { render, screen } from '@testing-library/react'
import Card from './Card'
import Button from './Button'
import PersonChip from './PersonChip'
import PageHeader from './PageHeader'
import DisplayDemo from './demos/DisplayDemo'

test('Card with href links its title to the full page', () => { render(<Card title="To-do" href="/projects">x</Card>); expect(screen.getByRole('link', { name: 'To-do' })).toHaveAttribute('href', '/projects') })
test('Button with href is a link, without it a button', () => { render(<><Button href="/a">Go</Button><Button>Save</Button></>); expect(screen.getByRole('link', { name: 'Go' })).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button') })
test('PersonChip shows Nobody for no owner', () => { render(<PersonChip name={null} />); expect(screen.getByText('Nobody')).toBeInTheDocument() })
test('PageHeader has the one h1', () => { render(<PageHeader title="Orders" />); expect(screen.getByRole('heading', { level: 1, name: 'Orders' })).toBeInTheDocument() })
test('DisplayDemo renders no h1 and logs no errors', () => { const err = vi.spyOn(console, 'error'); render(<DisplayDemo />); expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0); expect(err).not.toHaveBeenCalled(); err.mockRestore() })
