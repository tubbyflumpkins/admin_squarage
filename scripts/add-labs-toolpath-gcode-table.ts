import { config } from 'dotenv'
import path from 'path'
import { drizzle } from 'drizzle-orm/neon-http'
import { neon } from '@neondatabase/serverless'
import { sql } from 'drizzle-orm'

// Load environment variables first
config({ path: path.resolve(process.cwd(), '.env.local') })

// Creates labs_toolpath_gcode: the G-code a Squarage Labs toolpath was saved with, as the zip of
// its .nc files cut into chunks, so another computer downloads it instead of rebuilding it.
// Matches labsToolpathGcode in lib/db/schema.ts. Safe to run more than once.
async function addLabsToolpathGcodeTable() {
  try {
    const DATABASE_URL = process.env.DATABASE_URL

    if (!DATABASE_URL) {
      throw new Error('DATABASE_URL not found in environment variables')
    }

    console.log('Connecting to database...')
    const client = neon(DATABASE_URL)
    const db = drizzle(client)

    console.log('Creating labs_toolpath_gcode table...')
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS "labs_toolpath_gcode" (
        "toolpath_id" varchar(255) NOT NULL,
        "seq" integer NOT NULL,
        "total" integer NOT NULL,
        "bytes" bytea NOT NULL,
        "meta" jsonb NOT NULL,
        "created_by" varchar(255),
        "created_at" timestamp DEFAULT now() NOT NULL,
        CONSTRAINT "labs_toolpath_gcode_toolpath_id_seq_pk" PRIMARY KEY("toolpath_id","seq")
      )
    `)

    console.log('✅ labs_toolpath_gcode created successfully!')

    // Exit the process
    process.exit(0)
  } catch (error) {
    console.error('❌ Error creating labs_toolpath_gcode:', error)
    process.exit(1)
  }
}

addLabsToolpathGcodeTable()
