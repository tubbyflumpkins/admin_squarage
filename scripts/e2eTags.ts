/**
 * The shape of an HTML page with nothing a person wrote in it: tag names, React's own stream ids and `hidden`,
 * and React's stream comments. For a failing e2e test to say what the server sent without being able to print a
 * name: the tests' database is a branch of the studio's copy, so a page's text and attribute values (a title, an
 * aria-label, a field's value) may hold real names.
 *
 * Kept: `<tag>`, `</tag>`; an id only when it is one of React's (`S:1`, `B:0`, `P:2`, `_R_`); `hidden`; a script's
 * `src` as the bare word `src`; comments only when they are React's markers (`$`, `$?`, `$~`, `$!`, `/$`, `&`,
 * `/&`), written as they are. Dropped: every text node, every other attribute and every attribute's value, the
 * insides of `script`, `style`, `textarea` and `title`, and any other comment.
 */
export function tagsOnly(html: string): string {
  const OPEN = '\u0001'
  const CLOSE = '\u0002'
  const reactId = /\sid="((?:S|B|P):[0-9a-f]+|_R_)"/
  const tag = (slash: string, name: string, attrs: string) => {
    const id = reactId.exec(attrs)?.[1]
    const src = name.toLowerCase() === 'script' && /\ssrc=/.test(attrs) ? ' src' : ''
    const hidden = /\shidden(?=[\s=>/]|$)/.test(attrs) ? ' hidden' : ''
    return `${OPEN}${slash}${name.toLowerCase()}${id ? ` id=${id}` : ''}${src}${hidden}${CLOSE}`
  }
  return (
    html
      // the insides of the elements whose text is not markup, whole
      .replace(/<(script|style|textarea|title)\b([^>]*)>[\s\S]*?<\/\1\s*>/gi, (_all, name: string, attrs: string) => tag('', name, attrs))
      // React's markers kept, every other comment gone
      .replace(/<!--([\s\S]*?)-->/g, (_all, data: string) => (/^(\$[?~!]?|\/\$|&|\/&)$/.test(data) ? `${OPEN}!--${data}--${CLOSE}` : ''))
      .replace(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g, (_all, slash: string, name: string, attrs: string) => tag(slash, name, attrs))
      // whatever is left outside the kept pieces is text: gone
      .replace(new RegExp(`(^|${CLOSE})[^${OPEN}]*`, 'g'), '$1')
      .replaceAll(OPEN, '<')
      .replaceAll(CLOSE, '>')
  )
}

/** The pages whose address carries a bearer token: every segment after one of these is the token or under it. */
const TOKEN_PAGES = new Set(['pay', 'order', 'custom'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A segment shaped like an id or a token: a uuid, or 16 or more url-safe characters with a digit and no dot (a script's file name has a dot). */
const idLike = (segment: string) => UUID.test(segment) || (/^[A-Za-z0-9_-]{16,}$/.test(segment) && /\d/.test(segment))

/**
 * A stack line's page addresses (host already dropped) with nothing that is a bearer: after `/pay/`, `/order/` or
 * `/custom/` every segment is `<token>`, any other id-shaped segment is `<id>`, and a query or hash is dropped. The
 * route's words, a script's file name and the line and column stay, which is what a failing test needs to say where.
 */
export function safePaths(line: string): string {
  return line.replace(/(\/[^\s()|?#:]*)(?:[?#][^\s()|:]*)?/g, (_all, path: string) => {
    let under = false
    return path
      .split('/')
      .map((segment, at) => {
        if (at === 0 || segment === '') return segment
        if (under) return '<token>'
        if (TOKEN_PAGES.has(segment)) {
          under = true
          return segment
        }
        return idLike(segment) ? '<id>' : segment
      })
      .join('/')
  })
}
