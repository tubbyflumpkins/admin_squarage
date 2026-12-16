'use client'

import { useState, type ReactNode } from 'react'
import type { CalendarEntries, CalendarEntry } from '../calendarParts'
import { formatLongDay } from '../days'
import MonthGrid from '../MonthGrid'
import SectionLabel from '../SectionLabel'
import Text from '../Text'
import WeekColumns from '../WeekColumns'

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <SectionLabel>{name}</SectionLabel>
      {children}
    </section>
  )
}

/** The demo's days, fixed so the page looks the same whatever day it is. */
const TODAY = '2026-12-09'

function entries(select: (what: string) => void): CalendarEntries {
  const line = (key: string, label: string, more: Partial<CalendarEntry> = {}): CalendarEntry => ({ key, label, onSelect: () => select(label), ...more })
  return {
    '2026-12-01': [line('a', 'Order lumber', { quiet: true })],
    '2026-12-04': [line('b', 'Photo shoot', { time: '10am' })],
    '2026-12-07': [line('c', 'Studio meeting', { time: '9am' }), line('d', 'Send proofs', { quiet: true })],
    '2026-12-09': [
      line('e', 'Holiday market'),
      line('f', 'Studio meeting', { time: '9am' }),
      line('g', 'Call the printer', { time: '11:30am' }),
      line('h', 'Lunch with Ana', { time: '1pm' }),
      line('i', 'Pick up hardware', { time: '4pm' }),
      line('j', 'Price cards for the market', { quiet: true }),
    ],
    '2026-12-10': [line('k', 'Holiday market')],
    '2026-12-11': [line('l', 'Holiday market'), line('m', 'Invoice the shop', { quiet: true })],
    '2026-12-14': [line('n', 'Studio meeting', { time: '9am' })],
    '2026-12-21': [line('o', 'Studio meeting', { time: '9am' })],
    '2026-12-24': [line('p', 'Studio closed')],
    '2027-01-02': [line('q', 'Inventory count')],
  }
}

/** The month grid and the week columns, with a busy day, an event over three days and tasks due. */
export default function CalendarDemo() {
  const [selected, setSelected] = useState('Nothing yet.')
  const items = entries((what) => setSelected(what))
  const selectDay = (day: string, why: 'day' | 'more') => setSelected(`${formatLongDay(day)}${why === 'more' ? ', from its more' : ''}`)
  return (
    <div className="flex flex-col gap-10">
      <Text tone="muted" size="sm">
        Selected: {selected}
      </Text>
      <Part name="Month grid">
        <MonthGrid month={TODAY} today={TODAY} items={items} onSelectDay={selectDay} />
      </Part>
      <Part name="Week columns">
        <WeekColumns weekStart="2026-12-07" today={TODAY} items={items} onSelectDay={selectDay} />
      </Part>
    </div>
  )
}
