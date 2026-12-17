import { subscribersCsv } from './csv'

test('the header and a row per subscriber, with only the table\'s three columns', () => {
  const csv = subscribersCsv([
    { email: 'a@example.test', joined: '2026-12-01', source: 'popup' },
    { email: 'b@example.test', joined: '2026-12-02', source: 'footer' },
  ])
  expect(csv).toBe('Email,Joined,Source\r\na@example.test,2026-12-01,popup\r\nb@example.test,2026-12-02,footer\r\n')
})

test('quotes and commas are quoted, and a formula is made plain text', () => {
  const csv = subscribersCsv([{ email: '=HYPERLINK("x")@example.test', joined: '2026-12-01', source: 'a,b' }])
  expect(csv.split('\r\n')[1]).toBe('"\'=HYPERLINK(""x"")@example.test",2026-12-01,"a,b"')
})

test('no rows is the header alone', () => expect(subscribersCsv([])).toBe('Email,Joined,Source\r\n'))
