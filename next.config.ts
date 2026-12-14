import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import type { NextConfig } from 'next'
import { DRAWING_POLICY } from './src/catalog/drawingPolicy'

// Every build of React's reconciler that Next carries for the App Router's browser bundle
const CARRIED_RECONCILERS = /[\\/]next[\\/]dist[\\/]compiled[\\/]react-dom(-experimental)?[\\/]cjs[\\/]react-dom-(client|profiling|unstable_testing)\.[a-z]+\.js$/

// Turbopack ignores the webpack rule below, so a Turbopack build or dev server stops here, loudly
const { refuseTurbopack } = createRequire(import.meta.url)('./scripts/reactPingBackport.cjs') as { refuseTurbopack: (env: NodeJS.ProcessEnv) => void }
refuseTurbopack(process.env)

// Every answer: never framed by another site, no type sniffing, the referrer kept to the origin elsewhere
const SECURITY_HEADERS = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
]

// A labs drawing (a preset's file, a saved design's route) is an SVG from labs: as an image it may run and load
// nothing, even opened on its own. This policy replaces the one above for them (the later entry wins, and over
// the route's own header too, so both take the one string from drawingPolicy.ts); X-Frame-Options still refuses framing.
const DRAWINGS = ['/presets/:file*', '/products/designs/:id/thumb']

const nextConfig: NextConfig = {
  // npm run build:check builds into .next-check, so it never breaks the dev server's .next
  distDir: process.env.NEXT_DIST_DIR || '.next',
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }, ...DRAWINGS.map((source) => ({ source, headers: [{ key: 'Content-Security-Policy', value: DRAWING_POLICY }] }))]
  },
  // The React that Next 15.5 carries drops a wake-up that lands mid-render, and a refreshed page then shows its
  // old data until the next click. The loader carries React 19.3's fix into it (scripts/reactPingBackport.cjs
  // says how, and when to remove it). It runs first, on the file as shipped.
  webpack(config) {
    config.module.rules.push({ test: CARRIED_RECONCILERS, enforce: 'pre', loader: resolve('scripts/reactPingBackport.cjs') })
    return config
  },
}

export default nextConfig
