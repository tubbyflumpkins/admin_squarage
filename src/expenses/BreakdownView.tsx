import BarChart from '@/kit/BarChart'
import Card from '@/kit/Card'
import EmptyState from '@/kit/EmptyState'
import List from '@/kit/List'
import { formatMoney } from '@/kit/money'
import ShareBars from '@/kit/ShareBars'
import Stat from '@/kit/Stat'
import Text from '@/kit/Text'
import type { Breakdown, Share } from './breakdown'

/** Whole dollars, for the bars. */
const dollars = (cents: number) => formatMoney(Math.round(cents / 100) * 100)
/** To the cent, for the tables. */
const exact = (cents: number) => formatMoney(cents, { cents: 'always' })

/** A share of the total, "42%", "<1%" for a sliver. */
function percent(cents: number, total: number): string {
  if (total <= 0) return ''
  const share = (cents / total) * 100
  return share > 0 && share < 1 ? '<1%' : `${Math.round(share)}%`
}

/** Bars in whole dollars, then the same rows to the cent with their share of the total. */
function Split({ title, label, rows, total }: { title: string; label: string; rows: Share[]; total: number }) {
  return (
    <Card title={title}>
      <div className="flex flex-col gap-4">
        <ShareBars label={label} rows={rows.map((r) => ({ label: r.name, value: r.cents }))} format={dollars} />
        <List
          columns={[
            { key: 'name', render: (r) => r.name },
            { key: 'cents', align: 'right', render: (r) => <Text as="span" size="sm" numeric>{exact(r.cents)}</Text> },
            { key: 'share', align: 'right', render: (r) => <Text as="span" size="sm" tone="muted" numeric>{percent(r.cents, total)}</Text> },
          ]}
          rows={rows}
          rowKey={(r) => r.name}
          dense
          empty={{ title: 'Nothing here.' }}
        />
      </div>
    </Card>
  )
}

/**
 * Where the money went in one period: the total out and in, money out split by category and by who paid, and
 * money out over time (month by month for a year, year by year for All). Bars in whole dollars, the tables under
 * them to the cent. No hooks: the page renders it.
 */
export default function BreakdownView({ data, periodName }: { data: Breakdown; periodName: string }) {
  const out = data.outCount === 1 ? '1 expense' : `${data.outCount} expenses`
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <div className="grid grid-cols-2 gap-6">
          <Stat label="Spent" value={exact(data.spentCents)} note={`${out}, ${periodName}`} />
          <Stat label="Money in" value={exact(data.inCents)} />
        </div>
      </Card>
      {data.outCount === 0 ? (
        <EmptyState title={`No money out in ${periodName}.`} />
      ) : (
        <>
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
            <Split title="By category" label={`Money out by category, ${periodName}`} rows={data.byCategory} total={data.spentCents} />
            <Split title="By who paid" label={`Money out by who paid, ${periodName}`} rows={data.byPaidBy} total={data.spentCents} />
          </div>
          {data.timeline && data.timeline.points.length > 0 && (
            <Card title={data.timeline.unit === 'month' ? 'Month by month' : 'Year by year'}>
              <div className="flex flex-col gap-4">
                <BarChart
                  label={`Money out ${data.timeline.unit === 'month' ? 'by month' : 'by year'}, ${periodName}`}
                  series={[{ name: 'Spent', tone: 'green' }]}
                  groups={data.timeline.points.map((p) => ({ label: p.label, values: [p.cents] }))}
                  format={dollars}
                />
                <List
                  columns={[
                    { key: 'label', render: (p) => p.label },
                    { key: 'cents', align: 'right', render: (p) => <Text as="span" size="sm" numeric>{exact(p.cents)}</Text> },
                  ]}
                  rows={data.timeline.points}
                  rowKey={(p) => p.label}
                  dense
                  empty={{ title: 'Nothing here.' }}
                />
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  )
}
