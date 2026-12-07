import { initials } from './format'

test.each([['Thomas Reed', 'TR'], ['mateo', 'M'], ['  Dylan   James Selden ', 'DS'], ['', '?'], ['   ', '?']])('initials(%j) = %s', (name, out) => expect(initials(name)).toBe(out))
