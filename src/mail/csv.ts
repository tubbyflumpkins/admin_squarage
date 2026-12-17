// The subscribers' CSV: exactly the table's columns, nothing else. A cell is quoted, and one that a spreadsheet
// would read as a formula (a leading = + - @, tab or return) is made plain text with a leading apostrophe.

export const SUBSCRIBER_COLUMNS = ['Email', 'Joined', 'Source'] as const

const FORMULA = /^[=+\-@\t\r]/

function cell(value: string): string {
  const safe = FORMULA.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function subscribersCsv(rows: { email: string; joined: string; source: string }[]): string {
  return [SUBSCRIBER_COLUMNS.join(','), ...rows.map((row) => [row.email, row.joined, row.source].map(cell).join(','))].join('\r\n') + '\r\n'
}
