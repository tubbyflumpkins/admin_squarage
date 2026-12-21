import { safePaths, tagsOnly } from './e2eTags'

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

describe('safePaths: a page address in a stack line, with nothing that is a bearer', () => {
  test('every segment after /pay/, /order/ and /custom/ is a placeholder, and so is anything shaped like an id', () => {
    expect(safePaths('at hydrate (/pay/Ab3dEfGh1jKlMn0pQrStUv:12:5)')).toBe('at hydrate (/pay/<token>:12:5)')
    expect(safePaths('at x (/order/abcdefghijklmnopqrstuvwxyz0123456789abcdefghijkl/receipt:1:2)')).toBe('at x (/order/<token>/<token>:1:2)')
    expect(safePaths('at y (/custom/AbCdEf12:3:4)')).toBe('at y (/custom/<token>:3:4)')
    expect(safePaths('at z (/orders/3f2a1b9c-8d7e-4f50-a1b2-c3d4e5f60718:9:9)')).toBe('at z (/orders/<id>:9:9)')
    expect(safePaths('at w (/products/a1b2c3d4e5f6g7h8i9/edit:1:1)')).toBe('at w (/products/<id>/edit:1:1)')
  })

  test('a query or hash is dropped; script file names, words and line numbers stay', () => {
    expect(safePaths('at q (/checkout?link=SECRETtoken123456789:2:3)')).toBe('at q (/checkout:2:3)')
    expect(safePaths('at r (/_next/static/chunks/app/page-3f2a1b9c8d7e6f50.js:1:200)')).toBe('at r (/_next/static/chunks/app/page-3f2a1b9c8d7e6f50.js:1:200)')
    expect(safePaths('at s (/orders/shipping:5:6) | at t (/settings:7:8)')).toBe('at s (/orders/shipping:5:6) | at t (/settings:7:8)')
  })
})
