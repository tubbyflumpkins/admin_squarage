import { config } from 'dotenv'
import path from 'path'
import { drizzle } from 'drizzle-orm/neon-http'
import { neon } from '@neondatabase/serverless'
import { sql } from 'drizzle-orm'

// Load environment variables first
config({ path: path.resolve(process.cwd(), '.env.local') })

// Creates the two tables Squarage Labs keeps its production work in: labs_nests (saved nests)
// and labs_toolpaths (saved CAM cut lists and tabs). Matches labsNests / labsToolpaths in
// lib/db/schema.ts. Safe to run more than once.
async function addLabsNestTables() {
  try {
    const DATABASE_URL = process.env.DATABASE_URL

    if (!DATABASE_URL) {
      throw new Error('DATABASE_URL not found in environment variables')
    }

    console.log('Connecting to database...')
    const client = neon(DATABASE_URL)
    const db = drizzle(client)

    console.log('Creating labs_nests table...')
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS "labs_nests" (
        "id" varchar(255) PRIMARY KEY NOT NULL,
        "name" varchar(255) NOT NULL,
        "design_id" varchar(255) NOT NULL,
        "data" jsonb NOT NULL,
        "created_by" varchar(255),
        "updated_by" varchar(255),
        "created_at" timestamp DEFAULT now() NOT NULL,
        "updated_at" timestamp DEFAULT now() NOT NULL,
        "deleted_at" timestamp
      )
    `)

    console.log('Creating labs_toolpaths table...')
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS "labs_toolpaths" (
        "id" varchar(255) PRIMARY KEY NOT NULL,
        "name" varchar(255) NOT NULL,
        "design_id" varchar(255) NOT NULL,
        "nest_id" varchar(255),
        "data" jsonb NOT NULL,
        "created_by" varchar(255),
        "updated_by" varchar(255),
        "created_at" timestamp DEFAULT now() NOT NULL,
        "updated_at" timestamp DEFAULT now() NOT NULL,
        "deleted_at" timestamp
      )
    `)

    console.log('✅ labs_nests and labs_toolpaths created successfully!')

    // Exit the process
    process.exit(0)
  } catch (error) {
    console.error('❌ Error creating labs nest tables:', error)
    process.exit(1)
  }
}

addLabsNestTables()
