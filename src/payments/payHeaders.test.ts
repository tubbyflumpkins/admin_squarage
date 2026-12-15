import nextConfig from '../../next.config'

test("a payment link and its form's checkout route send no referrer and ask not to be indexed, after the app's own headers", async () => {
  const rules = await nextConfig.headers!()
  const pay = rules.findIndex((rule) => rule.source === '/pay/:path*')
  expect(pay).toBeGreaterThan(rules.findIndex((rule) => rule.source === '/:path*'))
  expect(rules[pay].headers).toEqual([
    { key: 'Referrer-Policy', value: 'no-referrer' },
    { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
  ])
})
