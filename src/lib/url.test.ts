import { safeHttpUrl } from './url'

test('only http and https pass', () => {
  expect(safeHttpUrl('javascript:alert(1)')).toBeNull()
  expect(safeHttpUrl('JavaScript:alert(1)')).toBeNull()
  expect(safeHttpUrl('data:text/html,x')).toBeNull()
  expect(safeHttpUrl('mailto:a@example.com')).toBeNull()
  expect(safeHttpUrl('http://example.com/x')).toBe('http://example.com/x')
})

test('trimmed and normalised', () => expect(safeHttpUrl(' HTTPS://Example.com/a b ')).toBe('https://example.com/a%20b'))

test('a bare address gets https', () => {
  expect(safeHttpUrl('example.com')).toBe('https://example.com/')
  expect(safeHttpUrl('example.com/x?y=1')).toBe('https://example.com/x?y=1')
})

test('a protocol-relative or relative address, or nothing, is refused', () => {
  expect(safeHttpUrl('//evil.example')).toBeNull()
  expect(safeHttpUrl('/orders')).toBeNull()
  expect(safeHttpUrl('')).toBeNull()
  expect(safeHttpUrl('   ')).toBeNull()
  expect(safeHttpUrl('https://')).toBeNull()
  expect(safeHttpUrl('exa mple.com')).toBeNull()
})
