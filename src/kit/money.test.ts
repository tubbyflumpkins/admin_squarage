import { formatMoney, parseMoney } from './money'

test.each([['1,850', 185000], ['$692.16', 69216], ['12.5', 1250], ['19.99', 1999], ['0.07', 7], ['1,234,567.89', 123456789], [' 450 ', 45000], ['0', 0], ['.50', 50], ['$1,850.', 185000]])('parseMoney(%j) = %i', (t, c) => expect(parseMoney(t)).toBe(c))
test.each(['', '  ', 'abc', '-5', '1.999', '12.3.4', '$', '.', '$.'])('parseMoney(%j) is null', (t) => expect(parseMoney(t)).toBeNull())
test('formatMoney', () => { expect(formatMoney(185000)).toBe('$1,850'); expect(formatMoney(69216)).toBe('$692.16'); expect(formatMoney(0)).toBe('$0'); expect(formatMoney(185000, { cents: 'always' })).toBe('$1,850.00'); expect(formatMoney(-45000)).toBe('-$450') })
