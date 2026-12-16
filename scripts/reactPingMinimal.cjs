/**
 * The stuck update, at its smallest: no Next, no network, the React that Next carries for the App Router.
 *
 *   node scripts/reactPingMinimal.cjs shipped      as Next ships it
 *   node scripts/reactPingMinimal.cjs backported   through scripts/reactPingBackport.cjs
 *
 * Prints one line of JSON: { react, committed, shownAfterAnotherUpdate }.
 *
 * What it does: a transition replaces a child of an already-shown Suspense boundary with a lazy node. That is
 * what a refreshed page is to the browser: every async server component, and every element React moves to a
 * row of its own once a row passes 3,200 characters, arrives as one. The node's data lands while React has
 * yielded after first meeting it, before React has subscribed. A row that lands with nobody listening is only
 * parked ("resolved_model"), and in a production build its `then` answers at once, synchronously, when React
 * subscribes on its way out of the render. React 19.2's pingSuspendedRoot does nothing with a ping that
 * arrives inside the render phase of a root that is "suspended with delay": the lanes are then marked
 * suspended and nothing ever wakes them, until any other update on the page clears the mark.
 */
'use strict'
process.env.NODE_ENV = 'production'

const Module = require('node:module')
const { JSDOM } = require('jsdom')
const { backportPing } = require('./reactPingBackport.cjs')

if (process.argv[2] === 'backported') {
  const compile = Module.prototype._compile
  Module.prototype._compile = function (source, filename) {
    const isReconciler = /next[\\/]dist[\\/]compiled[\\/]react-dom[\\/]cjs[\\/]react-dom-client\./.test(filename)
    return compile.call(this, isReconciler ? backportPing(source).source : source, filename)
  }
}

const dom = new JSDOM('<!doctype html><div id="root"></div>')
globalThis.window = dom.window
globalThis.document = dom.window.document
// Next's own copies: the ones the App Router's browser bundle is built from
const React = require('next/dist/compiled/react')
const ReactDOM = require('next/dist/compiled/react-dom')
const { createRoot } = require('next/dist/compiled/react-dom/client')

/** A thenable that behaves as a Flight chunk does in a production build. */
function chunkOf(value) {
  return {
    status: 'pending',
    listeners: [],
    /** The row arrives. With nobody listening, Flight parks it and parses it when first asked. */
    arrive() {
      if (this.listeners.length === 0) this.status = 'resolved_model'
      else {
        this.status = 'fulfilled'
        for (const listener of this.listeners.splice(0)) listener(value)
      }
    },
    then(resolve) {
      if (this.status === 'resolved_model') this.status = 'fulfilled'
      if (this.status === 'fulfilled') resolve(value)
      else this.listeners.push(resolve)
    },
  }
}

/** A lazy node in children position: what `$L…` in a page's payload becomes. */
function lazyNode(chunk, value, onFirstMeeting) {
  let met = false
  return {
    $$typeof: Symbol.for('react.lazy'),
    _payload: chunk,
    _init(payload) {
      if (payload.status === 'resolved_model') payload.status = 'fulfilled'
      if (payload.status === 'fulfilled') return value
      if (!met) {
        met = true
        onFirstMeeting()
      }
      throw payload
    },
  }
}

let page
function Page() {
  const [child, setChild] = React.useState('old')
  const [, setOther] = React.useState(0)
  page = { setChild, setOther }
  return React.createElement(React.Suspense, { fallback: 'loading' }, React.createElement('p', null, child))
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const shown = () => document.getElementById('root').textContent

async function main() {
  createRoot(document.getElementById('root')).render(React.createElement(Page))
  await wait(30)
  const chunk = chunkOf('new')
  // The data lands in the gap: a microtask ends the very task React yielded in, before React resumes
  const node = lazyNode(chunk, 'new', () => queueMicrotask(() => chunk.arrive()))
  React.startTransition(() => page.setChild(node))
  await wait(200)
  const committed = shown() === 'new'
  page.setOther(1)
  await wait(30)
  console.log(JSON.stringify({ react: ReactDOM.version, committed, shownAfterAnotherUpdate: shown() }))
}

main().then(() => process.exit(0))
