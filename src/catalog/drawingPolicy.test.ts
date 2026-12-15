import nextConfig from '../../next.config'
import { DRAWING_POLICY } from './drawingPolicy'

test('a drawing may run, load, be framed by, send and base nothing', () => {
  expect(DRAWING_POLICY).toBe("default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
})

test("next.config.ts sets that same policy on both drawing paths, after the app's own, which keeps frame-ancestors 'none'", async () => {
  const rules = await nextConfig.headers!()
  const policyOf = (source: string) => rules.find((rule) => rule.source === source)?.headers.find((h) => h.key === 'Content-Security-Policy')?.value
  expect(policyOf('/:path*')).toBe("frame-ancestors 'none'")
  expect(policyOf('/presets/:file*')).toBe(DRAWING_POLICY)
  expect(policyOf('/products/designs/:id/thumb')).toBe(DRAWING_POLICY)
  expect(rules.map((rule) => rule.source)).toEqual(['/:path*', '/presets/:file*', '/products/designs/:id/thumb', '/pay/:path*'])
})
