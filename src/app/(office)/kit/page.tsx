import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import Button from '@/kit/Button'
import CalendarDemo from '@/kit/demos/CalendarDemo'
import DisplayDemo from '@/kit/demos/DisplayDemo'
import InputsDemo from '@/kit/demos/InputsDemo'
import ListDemo from '@/kit/demos/ListDemo'
import OverlaysDemo from '@/kit/demos/OverlaysDemo'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Kit · Squarage Admin' }

// Each demo already names its parts with h2s, so a group gets a jump target, not another h2 above them
const GROUPS = [
  { id: 'display', label: 'Display', Demo: DisplayDemo },
  { id: 'inputs', label: 'Inputs', Demo: InputsDemo },
  { id: 'overlays', label: 'Overlays', Demo: OverlaysDemo },
  { id: 'list', label: 'List', Demo: ListDemo },
  { id: 'calendar', label: 'Calendar', Demo: CalendarDemo },
]

/** Every part of the kit on one page, to look at side by side. */
export default async function KitPage() {
  await requireSection('kit')
  return (
    <>
      <PageHeader
        title="Kit"
        actions={GROUPS.map((g) => (
          <Button key={g.id} href={`#${g.id}`}>
            {g.label}
          </Button>
        ))}
      >
        Every part, in every variant.
      </PageHeader>
      <div className="flex flex-col gap-16">
        {GROUPS.map(({ id, Demo }) => (
          <div key={id} id={id}>
            <Demo />
          </div>
        ))}
      </div>
    </>
  )
}
