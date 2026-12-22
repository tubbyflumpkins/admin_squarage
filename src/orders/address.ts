import type { StoredShipTo } from '@/shipping/labels'

// The order's address as the Customer form shows and saves it. Pure and client-safe: only types come from the
// shipping's rules (labels.ts), which own the stored shape (`orders.ship_to`) and what a label needs of it.

/** The address fields of the Customer form: the name it goes to, then the address a label needs. */
export type AddressFields = { shipName: string; line1: string; line2: string; city: string; state: string; postalCode: string }

const NONE = { line1: '', line2: '', city: '', state: '', postalCode: '' }
const LAST_LINE = /^(.+?),\s*([A-Za-z]{2})\.?\s+(\d{5}(?:-\d{4})?)$/

/**
 * An address typed as one text, as its fields, or null when it is not plainly one: its last line "City, ST 90012"
 * under one or two street lines (the shape the website's orders and this form write), or all of it on one line
 * with commas ("12 Main St, Apt 4, Portland, OR 97201"). Nothing is guessed: a text of another shape is left for
 * a person to retype.
 */
export function addressFromText(text: string): Omit<AddressFields, 'shipName'> | null {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  if (lines.length === 1) {
    const parts = lines[0].split(',').map((part) => part.trim()).filter(Boolean)
    if (parts.length < 3 || parts.length > 4) return null
    const last = LAST_LINE.exec(`${parts[parts.length - 2]}, ${parts[parts.length - 1]}`)
    if (!last) return null
    return { line1: parts[0], line2: parts.length === 4 ? parts[1] : '', city: last[1], state: last[2].toUpperCase(), postalCode: last[3] }
  }
  if (lines.length < 2 || lines.length > 3) return null
  const last = LAST_LINE.exec(lines[lines.length - 1])
  if (!last) return null
  return { line1: lines[0], line2: lines.length === 3 ? lines[1] : '', city: last[1], state: last[2].toUpperCase(), postalCode: last[3] }
}

/**
 * What the Customer form opens with: the stored address as data when the order has it (a website order's, or
 * one this form saved), else the old text read as an address when it plainly is one, else empty fields. The
 * name it goes to is the stored one, or the customer's.
 */
export function addressFieldsOf(shipTo: StoredShipTo | null, text: string, customerName: string): AddressFields {
  if (shipTo) {
    const { line1, line2, city, state, postal_code: postalCode } = shipTo.address
    return { shipName: shipTo.name === '' ? customerName : shipTo.name, line1, line2: line2 ?? '', city, state, postalCode }
  }
  return { shipName: customerName, ...(addressFromText(text) ?? NONE) }
}

/** Whether the form's address fields are all empty: no address was typed. */
export function noAddress(fields: Omit<AddressFields, 'shipName'>): boolean {
  return [fields.line1, fields.line2, fields.city, fields.state, fields.postalCode].every((part) => part.trim() === '')
}

/** Whether two states of the address fields are the same address, going to the same name (each part trimmed). */
export function sameFields(a: AddressFields, b: AddressFields): boolean {
  return (['shipName', 'line1', 'line2', 'city', 'state', 'postalCode'] as const).every((key) => a[key].trim() === b[key].trim())
}

/**
 * The address as the Customer card shows it, a line each: the name it goes to when it is not the customer's, the
 * street lines, then "City, ST 90012". An order with no address as data shows the text it has, as typed. None: [].
 */
export function addressLines(shipTo: StoredShipTo | null, text: string, customerName: string): string[] {
  if (!shipTo) return text.split('\n').map((line) => line.trim()).filter(Boolean)
  const { line1, line2, city, state, postal_code: postalCode } = shipTo.address
  return [shipTo.name !== '' && shipTo.name !== customerName.trim() ? shipTo.name : '', line1, line2 ?? '', `${city}, ${state} ${postalCode}`].filter((line) => line !== '')
}
