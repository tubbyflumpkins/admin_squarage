/**
 * One-off: adds the Lighting collection (Pen Lamp) and the Blob collection
 * (Speakers) to the sales tracker's product catalog.
 *
 * Idempotent: a collection or product that already exists by name is left
 * alone, so the script is safe to run again. Products start at $0 revenue;
 * set the real default in Sales → Settings.
 *
 * Run: npx tsx scripts/add-lighting-blob-collections.ts
 *
 * Reload any sales tab that was open while this ran: the sales page saves its
 * whole catalog, and a tab loaded before these rows existed deletes them on
 * its next save.
 */
import { config } from 'dotenv'
import path from 'path'
import { neon } from '@neondatabase/serverless'

config({ path: path.resolve(process.cwd(), '.env.local') })

const CATALOG = [
  {
    id: 'col-lighting',
    name: 'Lighting',
    color: '#F5B74C',
    products: [{ id: 'prod-pen-lamp', name: 'Pen Lamp', revenue: 0 }],
  },
  {
    id: 'col-blob',
    name: 'Blob',
    color: '#4A9B4E',
    products: [{ id: 'prod-blob-speakers', name: 'Speakers', revenue: 0 }],
  },
]

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL not found in .env.local')
  const sql = neon(url)

  for (const collection of CATALOG) {
    const existing = await sql`
      SELECT id FROM collections WHERE lower(name) = lower(${collection.name}) LIMIT 1
    `
    let collectionId: string
    if (existing.length > 0) {
      collectionId = existing[0].id
      console.log(`= collection "${collection.name}" already exists (${collectionId})`)
    } else {
      collectionId = collection.id
      const availableColors = JSON.stringify([{ value: collection.color, name: collection.color }])
      await sql`
        INSERT INTO collections (id, name, color, available_colors)
        VALUES (${collectionId}, ${collection.name}, ${collection.color}, ${availableColors}::jsonb)
        ON CONFLICT (id) DO NOTHING
      `
      console.log(`+ collection "${collection.name}" (${collectionId})`)
    }

    for (const product of collection.products) {
      const existingProduct = await sql`
        SELECT id FROM products
        WHERE collection_id = ${collectionId} AND lower(name) = lower(${product.name})
        LIMIT 1
      `
      if (existingProduct.length > 0) {
        console.log(`  = product "${product.name}" already exists (${existingProduct[0].id})`)
        continue
      }
      await sql`
        INSERT INTO products (id, name, revenue, collection_id)
        VALUES (${product.id}, ${product.name}, ${product.revenue}, ${collectionId})
        ON CONFLICT (id) DO NOTHING
      `
      console.log(`  + product "${product.name}" (${product.id})`)
    }
  }

  const rows = await sql`
    SELECT c.name AS collection, p.name AS product, p.revenue
    FROM collections c LEFT JOIN products p ON p.collection_id = c.id
    ORDER BY c.created_at, p.name
  `
  console.table(rows)
}

main().catch(error => {
  console.error('❌ Failed:', error)
  process.exit(1)
})
