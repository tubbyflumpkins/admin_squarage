import { allowedOrigins, corsHeaders, DEFAULT_ALLOWED_ORIGINS } from './cors'

const common = {
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
}

test("the old route's defaults, and ALLOWED_ORIGINS split as it was", () => {
  // the website's canonical host is www (the bare host only redirects to it): the default names both
  expect(allowedOrigins(undefined)).toEqual(['http://localhost:3000', 'http://localhost:3001', 'https://squarage.com', 'https://www.squarage.com'])
  expect(corsHeaders('https://www.squarage.com', allowedOrigins(undefined))['Access-Control-Allow-Origin']).toBe('https://www.squarage.com')
  expect(allowedOrigins('https://www.squarage.com,https://squarage.com')).toEqual(['https://www.squarage.com', 'https://squarage.com'])
  expect(allowedOrigins('')).toEqual([''])
})

test('an allowed origin is echoed; any other, or none, gets the first allowed origin', () => {
  expect(corsHeaders('https://squarage.com', DEFAULT_ALLOWED_ORIGINS)).toEqual({ 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://squarage.com', ...common })
  expect(corsHeaders('https://evil.example', DEFAULT_ALLOWED_ORIGINS)['Access-Control-Allow-Origin']).toBe('http://localhost:3000')
  expect(corsHeaders(null, DEFAULT_ALLOWED_ORIGINS)['Access-Control-Allow-Origin']).toBe('http://localhost:3000')
})

test('the preflight carries no Content-Type', () => {
  expect(corsHeaders('http://localhost:3001', DEFAULT_ALLOWED_ORIGINS, { preflight: true })).toEqual({ 'Access-Control-Allow-Origin': 'http://localhost:3001', ...common })
})

test('* allows any origin', () => {
  expect(corsHeaders('https://anything.example', ['https://squarage.com', '*'])['Access-Control-Allow-Origin']).toBe('https://anything.example')
})

test('a *. entry allows the domain and its subdomains by whole labels only', () => {
  const allowed = ['https://first.example', '*.squarage.com']
  for (const origin of ['https://squarage.com', 'https://www.squarage.com', 'http://a.b.squarage.com']) {
    expect(corsHeaders(origin, allowed)['Access-Control-Allow-Origin']).toBe(origin)
  }
  for (const origin of ['https://evilsquarage.com', 'https://squarage.com.evil.example', 'null']) {
    expect(corsHeaders(origin, allowed)['Access-Control-Allow-Origin']).toBe('https://first.example')
  }
  // With a scheme, only that scheme
  expect(corsHeaders('https://www.squarage.com', ['https://*.squarage.com'])['Access-Control-Allow-Origin']).toBe('https://www.squarage.com')
  expect(corsHeaders('http://www.squarage.com', ['https://first.example', 'https://*.squarage.com'])['Access-Control-Allow-Origin']).toBe('https://first.example')
})

test('every answer says Vary: Origin, echoed or not', () => {
  expect(corsHeaders('https://squarage.com', DEFAULT_ALLOWED_ORIGINS).Vary).toBe('Origin')
  expect(corsHeaders('https://evil.example', DEFAULT_ALLOWED_ORIGINS).Vary).toBe('Origin')
  expect(corsHeaders(null, DEFAULT_ALLOWED_ORIGINS, { preflight: true }).Vary).toBe('Origin')
})

test('a *. entry without a scheme allows web origins only', () => {
  const allowed = ['https://first.example', '*.squarage.com']
  for (const origin of ['javascript://x.squarage.com', 'file://x.squarage.com', 'ftp://x.squarage.com', 'data://x.squarage.com']) {
    expect(corsHeaders(origin, allowed)['Access-Control-Allow-Origin']).toBe('https://first.example')
  }
})
