import { tagsOnly } from './e2eTags'

const NAME = 'Pat Q. Invented'
const PAGE = `<!DOCTYPE html><html lang="en"><head><title>Order for ${NAME}</title><meta name="x" content="${NAME}"/><script src="/_next/static/chunks/main.js" async=""></script><style>.a::after{content:"${NAME}"}</style></head><body><div hidden=""><!--$--><!--/$--></div><header class="h-14" aria-label="${NAME}"><a href="/orders?who=${NAME}" title='${NAME} > "quoted"'>${NAME}</a></header><main><!--$?--><template id="B:0"></template><p role="status">Loading ${NAME}</p><!--/$--></main><div aria-live="polite"></div><script>self.__next_f.push([1,"${NAME}"])</script><script src="/x.js" id="_R_" async=""></script><div hidden id="S:0"><template id="P:1"></template><input value="${NAME}" id="customer-${NAME}"/><textarea>${NAME}</textarea><!-- ${NAME} --><!--$~--></div>${NAME}</body></html>`

test('tags, React\'s stream ids, hidden and React\'s markers are kept; every text, attribute value and other comment is gone', () => {
  expect(tagsOnly(PAGE)).toBe(
    '<html><head><title><meta><script src><style></head><body><div hidden><!--$--><!--/$--></div><header><a></a></header><main><!--$?--><template id=B:0></template><p></p><!--/$--></main><div></div><script><script id=_R_ src><div id=S:0 hidden><template id=P:1></template><input><textarea><!--$~--></div></body></html>',
  )
})

test('no name survives, wherever it was: text, an attribute, an id, a script, a style, a comment, after the last tag', () => {
  const tags = tagsOnly(PAGE)
  for (const word of ['Pat', 'Invented', 'Order', 'Loading', 'orders', 'quoted', 'customer', 'polite']) expect(tags).not.toContain(word)
})

test('text with no tag at all, and an empty page, leave nothing', () => {
  expect(tagsOnly(NAME)).toBe('')
  expect(tagsOnly('')).toBe('')
  expect(tagsOnly(`${NAME}<p>${NAME}</p>${NAME}`)).toBe('<p></p>')
  // a bare < or > in text is text
  expect(tagsOnly(`<p>${NAME} < 5 and 7 > 3 </p>`)).toBe('<p></p>')
})
