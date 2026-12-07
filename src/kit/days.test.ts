import { formatDay, todayInStudio } from './days'

test('today is the studio day, not the server day', () => { expect(todayInStudio(new Date('2026-12-07T05:30:00Z'))).toBe('2026-12-06'); expect(todayInStudio(new Date('2026-12-07T08:30:00Z'))).toBe('2026-12-07'); expect(todayInStudio(new Date('2026-07-01T06:59:00Z'))).toBe('2026-06-30') })
test('formatDay', () => { const t = '2026-12-06'; expect(formatDay('2026-12-06', t)).toBe('Today'); expect(formatDay('2026-12-07', t)).toBe('Tomorrow'); expect(formatDay('2026-12-13', t)).toBe('Dec 13'); expect(formatDay('2026-10-31', t)).toBe('Oct 31'); expect(formatDay('2027-01-15', t)).toBe('Jan 15, 2027') })
