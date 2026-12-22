import Link from 'next/link'
import type { JSX, ReactNode } from 'react'
import EmptyState from './EmptyState'

export interface ListColumn<Row> {
  key: string
  header?: string
  /** A grid track: '1fr', '120px'. Default '1fr' for the first column, 'max-content' after. */
  width?: string
  align?: 'left' | 'right'
  /** The cell wraps (a long unbroken word breaks where it must) instead of being cut with an ellipsis: for a tracking number that must be read whole. Not for the first column, which is the row's link. */
  wrap?: boolean
  /**
   * The cell holds a control (a `PillMenu`): it is raised above the row's link like `leading` and `trailing`, and
   * never clipped, so its menu can open over the rows below. Not for the first column, which is the row's link.
   */
  control?: boolean
  render: (row: Row) => ReactNode
}

export interface ListGroup<Row> {
  key: string
  label: string
  rows: readonly Row[]
  tone?: 'danger'
}

interface ListBaseProps<Row> {
  columns: readonly ListColumn<Row>[]
  /** A flat list… */
  rows?: readonly Row[]
  /** …or a grouped one. A group with no rows is not drawn. */
  groups?: readonly ListGroup<Row>[]
  rowKey: (row: Row) => string
  /** A 28px slot before the columns, its full width free: a 20px check circle fits with room. Never inside the row's link. */
  leading?: (row: Row) => ReactNode
  /** A slot after the columns, as wide as its content: a row's Menu. Never inside the row's link, never clipped. */
  trailing?: (row: Row) => ReactNode
  showHeader?: boolean
  /** The Home card size. */
  dense?: boolean
  /** Rows of two lines (a name with a quiet line beneath): at least 56px tall and growing with their content, not the fixed 44px. */
  roomy?: boolean
  empty: { title: string; hint?: string }
  /** e.g. a "Done (14)" link. */
  footer?: ReactNode
  /** The key of a row to mark for a moment, such as a task just added: a soft green tint and `data-marked`. The caller clears it. */
  markedKey?: string | null
}

/** A row either opens a page or is selected (to open a dialog, say), never both. */
export type ListProps<Row> = ListBaseProps<Row> &
  (
    | {
        /**
         * The row opens this page. The first column is wrapped in the row's link, so keep it plain content.
         * Controls go in `leading` or `trailing`, or in a column marked `control`, never in a plain column.
         */
        rowHref?: (row: Row) => string
        onRowSelect?: never
        canSelect?: never
      }
    | {
        /**
         * Pressing the row (a click, or Enter or Space on it) hands it here. The first column is wrapped in the
         * kit's own button, so keep it plain content. Controls go in `leading` or `trailing`, never in a column.
         */
        onRowSelect?: (row: Row) => void
        /** Which rows may be selected (all, when left out). A row refused is drawn plain: no button, no hover. */
        canSelect?: (row: Row) => boolean
        rowHref?: never
      }
  )

const LEADING_TRACK = '28px'

const TRAILING_TRACK = 'max-content'
const FRACTION = /^(\d*\.?\d+)fr$/

/**
 * The one grid-template-columns the header and every row share, so columns line up across groups.
 * A fractional track (1fr, 2fr, 1.5fr) is written minmax(0,Nfr) so a long cell cannot widen it.
 */
export function listTemplate(columns: readonly { width?: string }[], hasLeading: boolean, hasTrailing = false): string {
  const tracks = columns.map((c, i) => {
    const width = c.width ?? (i === 0 ? '1fr' : 'max-content')
    return FRACTION.test(width) ? `minmax(0,${width})` : width
  })
  return [...(hasLeading ? [LEADING_TRACK] : []), ...tracks, ...(hasTrailing ? [TRAILING_TRACK] : [])].join(' ')
}

/**
 * The table is the one grid; every rowgroup and row spans it and lays its cells on its tracks (subgrid),
 * so a max-content track is sized once across the whole list and the columns line up whatever their content.
 */
const subgrid = { gridTemplateColumns: 'subgrid' } as const
const spanAll = 'col-span-full grid'
// The list pulls itself out by 8px and the grid pads itself back in, so the tracks sit flush with the card's
// text and keep their stated widths. Each row reaches back out by the same 8px (-mx-2) and pads in again (px-2):
// to a subgrid the two cancel, so no track loses width, while the row's hover and hairline span the whole list.
const lineClass = `${spanAll} items-center -mx-2 px-2`
// A link in a later column of a linked row sits above the row link's stretched hit area. Controls do not:
// they belong in `leading`, `trailing` or a column marked `control`, which are raised whole.
const raised = '[&_a]:relative [&_a]:z-10'
// The first cell's link or button stretches over the whole row (after:absolute inset-0), with the focus ring on that stretch
const stretched = `block w-full truncate outline-none after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-[-2px] focus-visible:after:outline-squarage-green`
// A cell that holds a control, above the row link. While its menu is open it rises over the later rows' cells too,
// so the menu's panel is never painted under them.
const controlClass = 'relative z-10 flex items-center has-[[aria-expanded=true]]:z-20'
// The trailing slot is one, at the row's end
const trailingClass = `${controlClass} justify-end`

/**
 * Rows of anything: to-dos, orders, the schedule. A table to assistive tech (role="table", rows, cells).
 * No hooks and no 'use client', so a server page can pass it render functions.
 */
export default function List<Row>({
  columns,
  rows,
  groups,
  rowKey,
  rowHref,
  onRowSelect,
  canSelect,
  leading,
  trailing,
  showHeader = false,
  dense = false,
  roomy = false,
  empty,
  footer,
  markedKey = null,
}: ListProps<Row>): JSX.Element {
  const template = listTemplate(columns, leading !== undefined, trailing !== undefined)
  const sections: readonly ListGroup<Row>[] = groups
    ? groups.filter((g) => g.rows.length > 0)
    : [{ key: '', label: '', rows: rows ?? [] }].filter((g) => g.rows.length > 0)
  const colCount = columns.length + (leading ? 1 : 0) + (trailing ? 1 : 0)
  const rowHeight = dense ? 'h-9 text-[13px]' : roomy ? 'min-h-14 py-2 text-[15px]' : 'h-11 text-[15px]'

  function renderRow(row: Row, index: number) {
    const href = rowHref?.(row)
    const selectable = onRowSelect !== undefined && (canSelect?.(row) ?? true)
    const pressable = href !== undefined || selectable
    const key = rowKey(row)
    const marked = markedKey !== null && key === markedKey
    return (
      <div
        key={key}
        role="row"
        data-list-row=""
        data-marked={marked ? '' : undefined}
        style={subgrid}
        className={`${lineClass} ${rowHeight} relative text-squarage-black transition-colors duration-150 ${index > 0 ? 'border-t border-gray-100' : ''} ${marked ? 'bg-squarage-green/10' : pressable ? 'hover:bg-gray-50' : ''}`}
      >
        {leading && (
          <div role="cell" className="relative z-10 flex items-center">
            {leading(row)}
          </div>
        )}
        {columns.map((column, i) => {
          const align = column.align === 'right' ? 'text-right' : ''
          if (href && i === 0) {
            return (
              <div key={column.key} role="cell" data-list-cell={column.key} className={`min-w-0 ${align}`}>
                <Link href={href} className={stretched}>
                  {column.render(row)}
                </Link>
              </div>
            )
          }
          if (onRowSelect && selectable && i === 0) {
            return (
              <div key={column.key} role="cell" data-list-cell={column.key} className={`min-w-0 ${align}`}>
                <button type="button" data-list-select="" onClick={() => onRowSelect(row)} className={`${stretched} cursor-pointer ${align || 'text-left'}`}>
                  {column.render(row)}
                </button>
              </div>
            )
          }
          if (column.control) {
            return (
              <div key={column.key} role="cell" data-list-cell={column.key} className={`${controlClass} ${column.align === 'right' ? 'justify-end' : ''}`}>
                {column.render(row)}
              </div>
            )
          }
          return (
            <div key={column.key} role="cell" data-list-cell={column.key} className={`min-w-0 ${column.wrap ? '[overflow-wrap:anywhere]' : 'truncate *:align-middle'} ${align} ${pressable ? raised : ''}`}>
              {column.render(row)}
            </div>
          )
        })}
        {trailing && (
          <div role="cell" data-list-trailing="" className={trailingClass}>
            {trailing(row)}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="-mx-2">
      {sections.length === 0 ? (
        <EmptyState title={empty.title} hint={empty.hint} />
      ) : (
        <div role="table" data-list-grid="" style={{ gridTemplateColumns: template }} className="grid gap-x-4 px-2">
          {showHeader && (
            <div role="rowgroup" style={subgrid} className={spanAll}>
              <div
                role="row"
                data-list-header=""
                style={subgrid}
                className={`${lineClass} h-8 border-b border-gray-100 text-[12px] text-squarage-black/50`}
              >
                {leading && <div role="columnheader" />}
                {columns.map((column) => (
                  <div
                    key={column.key}
                    role="columnheader"
                    className={`min-w-0 truncate ${column.align === 'right' ? 'text-right' : ''}`}
                  >
                    {column.header}
                  </div>
                ))}
                {trailing && <div role="columnheader" />}
              </div>
            </div>
          )}
          {sections.map((group, g) => (
            <div key={group.key} role="rowgroup" style={subgrid} className={`${spanAll} ${g > 0 ? (dense ? 'mt-4' : 'mt-6') : showHeader ? 'mt-1' : ''}`}>
              {group.label && (
                <div role="row" style={subgrid} className={`${spanAll} -mx-2 px-2 pb-1`}>
                  <div role="cell" aria-colspan={colCount} className="col-span-full">
                    <h4
                      className={`text-[13px] font-medium ${group.tone === 'danger' ? 'text-squarage-red' : 'text-squarage-black/60'}`}
                    >
                      {group.label}
                    </h4>
                  </div>
                </div>
              )}
              {group.rows.map(renderRow)}
            </div>
          ))}
        </div>
      )}
      {footer != null && <div data-list-footer="" className="mt-2 border-t border-gray-100 px-2 pt-3 text-[13px]">{footer}</div>}
    </div>
  )
}
