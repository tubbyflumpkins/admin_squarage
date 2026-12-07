import Link from 'next/link'
import type { JSX, ReactNode } from 'react'
import EmptyState from './EmptyState'

export interface ListColumn<Row> {
  key: string
  header?: string
  /** A grid track: '1fr', '120px'. Default '1fr' for the first column, 'max-content' after. */
  width?: string
  align?: 'left' | 'right'
  render: (row: Row) => ReactNode
}

export interface ListGroup<Row> {
  key: string
  label: string
  rows: readonly Row[]
  tone?: 'danger'
}

export interface ListProps<Row> {
  columns: readonly ListColumn<Row>[]
  /** A flat list… */
  rows?: readonly Row[]
  /** …or a grouped one. A group with no rows is not drawn. */
  groups?: readonly ListGroup<Row>[]
  rowKey: (row: Row) => string
  /** The row opens this page. */
  rowHref?: (row: Row) => string
  /** A 28px slot before the columns, its full width free: a 20px check circle fits with room. Never inside the row's link. */
  leading?: (row: Row) => ReactNode
  showHeader?: boolean
  /** The Home card size. */
  dense?: boolean
  empty: { title: string; hint?: string }
  /** e.g. a "Done (14)" link. */
  footer?: ReactNode
}

const LEADING_TRACK = '28px'

/**
 * The one grid-template-columns the header and every row share, so columns line up across groups.
 * A 1fr track is written minmax(0,1fr) so a long cell cannot widen it.
 */
export function listTemplate(columns: readonly { width?: string }[], hasLeading: boolean): string {
  const tracks = columns.map((c, i) => {
    const width = c.width ?? (i === 0 ? '1fr' : 'max-content')
    return width === '1fr' ? 'minmax(0,1fr)' : width
  })
  return (hasLeading ? [LEADING_TRACK, ...tracks] : tracks).join(' ')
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
// Controls inside a linked row sit above the link's stretched hit area.
const raised = '[&_a]:relative [&_a]:z-10 [&_button]:relative [&_button]:z-10 [&_input]:relative [&_input]:z-10 [&_select]:relative [&_select]:z-10'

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
  leading,
  showHeader = false,
  dense = false,
  empty,
  footer,
}: ListProps<Row>): JSX.Element {
  const template = listTemplate(columns, leading !== undefined)
  const sections: readonly ListGroup<Row>[] = groups
    ? groups.filter((g) => g.rows.length > 0)
    : [{ key: '', label: '', rows: rows ?? [] }].filter((g) => g.rows.length > 0)
  const colCount = columns.length + (leading ? 1 : 0)
  const rowHeight = dense ? 'h-9 text-[13px]' : 'h-11 text-[15px]'

  function renderRow(row: Row, index: number) {
    const href = rowHref?.(row)
    return (
      <div
        key={rowKey(row)}
        role="row"
        data-list-row=""
        style={subgrid}
        className={`${lineClass} ${rowHeight} relative text-squarage-black ${index > 0 ? 'border-t border-gray-100' : ''} ${href ? 'transition-colors duration-150 hover:bg-gray-50' : ''}`}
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
                <Link
                  href={href}
                  className={`block truncate outline-none after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-[-2px] focus-visible:after:outline-squarage-green`}
                >
                  {column.render(row)}
                </Link>
              </div>
            )
          }
          return (
            <div key={column.key} role="cell" data-list-cell={column.key} className={`min-w-0 truncate *:align-middle ${align} ${href ? raised : ''}`}>
              {column.render(row)}
            </div>
          )
        })}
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
