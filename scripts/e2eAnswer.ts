/**
 * A crafted server action call's own answer, picked out of everything the server sent back with it.
 *
 * The text a `Next-Action` POST answers is not the action's answer alone: when the action refreshed the office
 * (revalidateOffice) it carries the page it was posted to, drawn again, with every row that page shows. The
 * tests' database is a branch of the studio's copy, so those rows hold real names (labs' customer links on
 * Orders, for one). An assertion on the whole text prints all of it when it fails, into the run's log and
 * test-results/. So callAction (tests/e2e/orders.ts) hands back this and never the text: `ok`, the `message`,
 * the `fields`, and the `data` only when the spec asks for it (and knows it holds nothing but the test's own
 * values).
 *
 * The text is React's flight format: one row a line, `<id>:<json>`. Row 0 is the action's envelope, and its `a`
 * names the row that holds the answer (`"$@1"`). Anything that does not read that way is `{"unread":true}` with
 * the text's length: never the text.
 */
export function answerOf(text: string, keep: { data?: boolean } = {}): string {
  const unread = JSON.stringify({ unread: true, length: text.length })
  try {
    const row = (id: string): unknown => {
      const line = text.split('\n').find((candidate) => candidate.startsWith(`${id}:`))
      return line === undefined ? undefined : JSON.parse(line.slice(id.length + 1))
    }
    const envelope = row('0')
    if (typeof envelope !== 'object' || envelope === null) return unread
    const named = (envelope as { a?: unknown }).a
    const id = typeof named === 'string' ? /^\$@([0-9a-f]+)$/.exec(named)?.[1] : undefined
    const answer = id === undefined ? named : row(id)
    if (typeof answer !== 'object' || answer === null) return unread
    const { ok, message, fields, data } = answer as { ok?: unknown; message?: unknown; fields?: unknown; data?: unknown }
    if (typeof ok !== 'boolean') return unread
    return JSON.stringify({
      ok,
      ...(typeof message === 'string' ? { message: plain(message) } : {}),
      ...(typeof fields === 'object' && fields !== null ? { fields: wordsOf(fields) } : {}),
      // "$undefined" is how the format writes an answer with no data
      ...(keep.data && data !== undefined && data !== '$undefined' ? { data } : {}),
    })
  } catch {
    return unread
  }
}

/** The format doubles a leading `$` of a plain string. */
const plain = (value: string) => (value.startsWith('$$') ? value.slice(1) : value)

/** The fields' messages, by field: only the strings. */
function wordsOf(fields: object): Record<string, string> {
  return Object.fromEntries(Object.entries(fields).flatMap(([name, value]) => (typeof value === 'string' ? [[name, plain(value)]] : [])))
}
