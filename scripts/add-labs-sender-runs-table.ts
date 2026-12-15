import { config } from 'dotenv'
import path from 'path'
import { drizzle } from 'drizzle-orm/neon-http'
import { neon } from '@neondatabase/serverless'
import { sql } from 'drizzle-orm'

// Load environment variables first
config({ path: path.resolve(process.cwd(), '.env.local') })

// Creates labs_sender_runs: one row per file run that Squarage Sender (the desktop app at the
// AltMill) reports to labs through POST /api/sender/runs. Matches labsSenderRuns in
// lib/db/schema.ts. Safe to run more than once.
async function addLabsSenderRunsTable() {
  try {
    const DATABASE_URL = process.env.DATABASE_URL

    if (!DATABASE_URL) {
      throw new Error('DATABASE_URL not found in environment variables')
    }

    console.log('Connecting to database...')
    const client = neon(DATABASE_URL)
    const db = drizzle(client)

    console.log('Creating labs_sender_runs table...')
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS "labs_sender_runs" (
        "id" varchar(255) PRIMARY KEY NOT NULL,
        "toolpath_id" varchar(255) NOT NULL,
        "job_name" text NOT NULL,
        "file_name" text NOT NULL,
        "machine" varchar(32) NOT NULL,
        "started_at" timestamp with time zone NOT NULL,
        "ended_at" timestamp with time zone NOT NULL,
        "run_seconds" real NOT NULL,
        "outcome" varchar(16) NOT NULL,
        "stop_reason" varchar(32),
        "line_reached" integer NOT NULL,
        "total_lines" integer NOT NULL,
        "created_by" varchar(255),
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
      )
    `)

    console.log('✅ labs_sender_runs created successfully!')

    // Exit the process
    process.exit(0)
  } catch (error) {
    console.error('❌ Error creating labs_sender_runs:', error)
    process.exit(1)
  }
}

addLabsSenderRunsTable()
