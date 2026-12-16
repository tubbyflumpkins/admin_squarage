/**
 * A webpack loader (next.config.ts adds it) that carries one fix from React 19.3 into the React that Next 15.5
 * bundles for the App Router's browser code (19.2.0-canary-0bdb9206-20250818, in next/dist/compiled).
 *
 * The defect: pingSuspendedRoot does nothing with a ping that arrives inside the render phase while the root
 * is "suspended with delay". That happens when a transition (a server action's refreshed page, a
 * router.refresh, a change of search params) meets a lazy node inside an already-shown Suspense boundary and
 * the node's row lands while React has yielded, before it subscribed: the row's `then` answers synchronously,
 * the ping is dropped, the lanes are marked suspended and nothing wakes them. The page then keeps showing the
 * old data until any other update. scripts/reactPingMinimal.cjs shows it with no Next at all.
 *
 * The fix is React's own: such a ping is recorded in workInProgressRootPingedLanes, so the lanes are not marked
 * suspended and React renders again. React 19.3.1 has it; no Next 15 release does.
 *
 * A file that already has the fix passes through untouched. A file this cannot read fails the build: after a
 * Next upgrade, check its React's pingSuspendedRoot, then update this file or delete it. When the React Next
 * ships has the fix, scripts/reactPingBackport.test.ts goes red and lists what to delete: this file, its rule
 * and the refuseTurbopack call in next.config.ts, its test, scripts/reactPingMinimal.cjs, the e2e check in
 * tests/e2e/shell.spec.ts and the architecture skill's paragraph.
 *
 * CommonJS and plain JavaScript because webpack loads it as it is. webpack keeps what it returns in its cache
 * (per Next version and next.config.ts): after changing this file, remove the build folder's cache.
 */
'use strict'

// "Not rendering right now", as the production and the development builds spell it
const idle = String.raw`(0 === \(executionContext & 2\)|\(executionContext & RenderContext\) === NoContext)`
const record = String.raw`\(workInProgressRootPingedLanes \|= pingedLanes\)`
/** As shipped: restart if idle, else nothing. */
const DROPS = new RegExp(String.raw`\? ${idle} &&(\s*)prepareFreshStack\(root, 0\)(\s*): ${record}`, 'g')
/** As fixed: restart if idle, else record the ping. */
const RECORDS = new RegExp(String.raw`\? ${idle}\s*\? prepareFreshStack\(root, 0\)\s*: ${record}\s*: ${record}`, 'g')

/**
 * One build of React's reconciler, with a ping that lands mid-render recorded instead of dropped.
 * `backported` says whether anything changed. Throws if the source is neither the shipped nor the fixed form.
 */
function backportPing(source) {
  const dropping = source.match(DROPS)?.length ?? 0
  const recording = source.match(RECORDS)?.length ?? 0
  if (dropping === 1 && recording === 0) {
    // The same lines as before, so line numbers in stack traces and source maps still hold
    const fixed = '? $1$2? prepareFreshStack(root, 0) : (workInProgressRootPingedLanes |= pingedLanes)$3: (workInProgressRootPingedLanes |= pingedLanes)'
    return { source: source.replace(DROPS, fixed), backported: true }
  }
  if (dropping === 0 && recording === 1) return { source, backported: false }
  throw new Error(
    'scripts/reactPingBackport.cjs does not know this build of React: pingSuspendedRoot is neither as Next 15.5.29 ships it ' +
      'nor as React 19.3 fixed it. Read the top of that file before changing it.',
  )
}

/**
 * Turbopack ignores next.config.ts's `webpack`, so a Turbopack build would ship the defect without a word.
 * Next 15.5 sets TURBOPACK in the environment for `next build --turbopack` and `next dev --turbopack` (and
 * `next({ turbopack: true })`) before it loads next.config.ts, which calls this first: the build stops here.
 */
function refuseTurbopack(env) {
  if (env.TURBOPACK) {
    throw new Error(
      'This app builds with webpack, never Turbopack: Turbopack ignores the webpack rule that carries React\'s ping fix ' +
        '(scripts/reactPingBackport.cjs), so it would ship pages that keep their old data. Drop --turbopack.',
    )
  }
}

module.exports = function reactPingBackportLoader(source) {
  return backportPing(source).source
}
module.exports.backportPing = backportPing
module.exports.refuseTurbopack = refuseTurbopack
