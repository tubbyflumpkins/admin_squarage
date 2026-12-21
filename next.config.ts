import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import type { NextConfig } from 'next'
import { DRAWING_POLICY } from './src/catalog/drawingPolicy'
import { photoHostOf, photoPatterns } from './src/kit/photoHost'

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

// A customer's payment link (/pay/<token>) and its Pay button: the address carries the token, so nothing it leads
// to is told where the visitor came from, and no search engine keeps it. Later than SECURITY_HEADERS, so its
// Referrer-Policy wins. Cache-Control is the page's own (dynamic, so no-store) and the route's.
const PAY_HEADERS = [
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
]

// The photo store's public host (NEXT_PUBLIC_PHOTO_HOST, never written here). The image optimizer may fetch from it
// alone, https, under /catalog/; Photo asks the optimizer only for an address there. Unset: nothing is allowed, and
// Photo draws every address as it is (slower, never broken).
const PHOTO_HOST = photoHostOf(process.env.NEXT_PUBLIC_PHOTO_HOST)

const nextConfig: NextConfig = {
  // npm run build:check builds into .next-check, so it never breaks the dev server's .next
  distDir: process.env.NEXT_DIST_DIR || '.next',
  poweredByHeader: false,
  images: { remotePatterns: photoPatterns(PHOTO_HOST) },
  // The store's photo route (/api/store/photo/<id>) reads public/photo-backup/ from the function's disk while
  // PHOTO_BACKUP=on. On Vercel a file is there only if the build traced it into the function. The tracer finds the
  // folder today by following join(process.cwd(), 'public', …); this names it so a change to the route cannot
  // drop it unseen (src/store/photoTracing.test.ts). Keys are route globs, so the brackets are escaped.
  outputFileTracingIncludes: {
    '/api/store/photo/\\[id\\]': ['./public/photo-backup/**/*'],
  },
  async headers() {
    return [
      { source: '/:path*', headers: SECURITY_HEADERS },
      ...DRAWINGS.map((source) => ({ source, headers: [{ key: 'Content-Security-Policy', value: DRAWING_POLICY }] })),
      { source: '/pay/:path*', headers: PAY_HEADERS },
    ]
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
