import 'server-only'
import { neon } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-http'
import * as schema from './schema'

// The Neon HTTP client, as labs has it. Null without DATABASE_URL, so the build runs without one
// and every database read fails closed.
function connect() {
  const url = process.env.DATABASE_URL
  if (!url) {
    console.warn('DATABASE_URL not found. Database features will be disabled.')
    return null
  }
  return drizzle(neon(url), { schema })
}

export const db: ReturnType<typeof drizzle<typeof schema>> | null = connect()
