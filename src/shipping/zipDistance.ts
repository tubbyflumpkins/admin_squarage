import { CALIFORNIA_ZIP_CENTRES } from './californiaZips'

// Straight-line miles between the centres of two ZIP codes, for local delivery. Pure. The table is California's
// ZIP code tabulation areas (californiaZips.ts, built by scripts/buildZipCentres.ts from the Census Bureau's
// Gazetteer file). A ZIP that is not in it is unknown, and unknown is never local.

const EARTH_RADIUS_MILES = 3958.8

type Centre = { lat: number; lon: number }

let table: Map<string, Centre> | null = null
function centres(): Map<string, Centre> {
  if (table === null) {
    table = new Map()
    for (const line of CALIFORNIA_ZIP_CENTRES.split('\n')) {
      const [zip, lat, lon] = line.split(',')
      if (zip && lat && lon) table.set(zip, { lat: Number(lat), lon: Number(lon) })
    }
  }
  return table
}

/** The five digits of a ZIP or ZIP+4 as typed, or null. */
export function zip5(zip: string): string | null {
  const match = /^\s*(\d{5})(?:-?\d{4})?\s*$/.exec(zip)
  return match ? match[1] : null
}

const radians = (degrees: number) => (degrees * Math.PI) / 180

/** Great-circle miles between two ZIP codes' centres (haversine), or 'unknown' when either is not in the table. */
export function zipDistanceMiles(a: string, b: string): number | 'unknown' {
  const [from, to] = [zip5(a), zip5(b)]
  const start = from === null ? undefined : centres().get(from)
  const end = to === null ? undefined : centres().get(to)
  if (!start || !end) return 'unknown'
  const dLat = radians(end.lat - start.lat)
  const dLon = radians(end.lon - start.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(start.lat)) * Math.cos(radians(end.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(h)))
}
