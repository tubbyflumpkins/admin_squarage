import { answerOf } from './e2eAnswer'

// A page's rows as the server sends them back with an action that refreshed the office: the names here are invented
const PAGE = [
  '2:"$Sreact.fragment"',
  '3:I[9766,[],""]',
  '16:["$","$L18",null,{"rows":[{"id":"o-1","number":20023,"customerName":"Somebody Else"}]}]',
  '17:["$","div",null,{"children":["$","$L19",null,{"links":[{"token":"tok","customerName":"A Stranger"}]}]}]',
]
const sent = (answer: string, envelope = '0:{"a":"$@1","f":[[["",{"children":["(office)",{}]}]]],"b":"build"}') => [...PAGE.slice(0, 2), envelope, `1:${answer}`, ...PAGE.slice(2)].join('\n')

test('a refusal: ok, the message and the fields, and nothing of the page that came back with it', () => {
  const picked = answerOf(sent('{"ok":false,"message":"Check the form.","fields":{"shipName":"Add the street, city, state and ZIP."}}'))
  expect(picked).toBe('{"ok":false,"message":"Check the form.","fields":{"shipName":"Add the street, city, state and ZIP."}}')
  expect(picked).not.toContain('Somebody Else')
  expect(picked).not.toContain('A Stranger')
})

test('a success with no data reads {"ok":true}; its data is kept only when asked for', () => {
  expect(answerOf(sent('{"ok":true,"data":"$undefined"}'))).toBe('{"ok":true}')
  expect(answerOf(sent('{"ok":true,"data":"$undefined"}'), { data: true })).toBe('{"ok":true}')
  const made = '{"ok":true,"data":{"id":"o-1","number":41,"already":false}}'
  expect(answerOf(sent(made))).toBe('{"ok":true}')
  expect(answerOf(sent(made), { data: true })).toBe(made)
})

test('an action that refreshed nothing answers the same way', () => {
  expect(answerOf('0:{"a":"$@1","f":"$undefined","b":"build"}\n1:{"ok":false,"message":"That order is gone."}\n')).toBe('{"ok":false,"message":"That order is gone."}')
})

test('a message that starts with a dollar sign comes back as it was written', () => {
  expect(answerOf(sent('{"ok":false,"message":"$$5 is too little."}'))).toBe('{"ok":false,"message":"$5 is too little."}')
})

test('what does not read as an answer is never handed back: only that it was not read, and its length', () => {
  const page = PAGE.join('\n')
  for (const text of ['', page, `${page}\n0:{"a":"$@9"}`, sent('["$","div",null,{"customerName":"A Stranger"}]'), sent('{"customerName":"A Stranger"}'), '0:not json\n1:{"ok":true}', '<html>A Stranger</html>']) {
    expect(answerOf(text)).toBe(JSON.stringify({ unread: true, length: text.length }))
  }
})

test('a field whose value is not words is left out', () => {
  expect(answerOf(sent('{"ok":false,"message":"Check the form.","fields":{"a":"Add a name.","b":{"customerName":"A Stranger"}}}'))).toBe('{"ok":false,"message":"Check the form.","fields":{"a":"Add a name."}}')
})
