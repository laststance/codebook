import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { TURBOPACK_STORE_EXPRESSION } from '../constants'
import { executionOfTurbopackServerPause } from '../utils/executionOfTurbopackServerPause'
import { turbopackStoreOf } from '../utils/turbopackStoreOf'

const NEXT = 'file:///shop/node_modules/next/dist/compiled/next-server'
const CHUNK = 'file:///shop/.next/dev/server/chunks/ssr/_1p2oo7lb-b5ej._.js'

/** Frames as `Debugger.paused` gives them for Next 16.5.3. */
const HELPER = { functionName: 'addOrder', url: CHUNK }
const RENDER = {
  functionName: 'renderFunctionComponent',
  url: `${NEXT}/app-page-turbo.runtime.dev.js`,
}
const ACTION = {
  functionName: 'executeActionAndPrepareForRender',
  url: `${NEXT}/app-page-turbo.runtime.dev.js`,
}
const ROUTE = {
  functionName: 'do',
  url: `${NEXT}/app-route-turbo.runtime.dev.js`,
}
const RESUMED = {
  functionName: 'processTicksAndRejections',
  url: 'node:internal/process/task_queues',
}
const MODULE_LOAD = {
  functionName: 'instantiateModule',
  url: 'file:///shop/.next/dev/server/chunks/ssr/%5Bturbopack%5D_runtime.js',
}

/** The stacks of a loop that awaited so often that its caller fell off the end: js-debug keeps 32. */
const awaited = (left = 32): AwaitedStack => ({
  description: 'await',
  callFrames: [HELPER, RESUMED],
  ...(left > 1 && { parent: awaited(left - 1) }),
})
type AwaitedStack = NonNullable<
  Parameters<typeof executionOfTurbopackServerPause>[0]['asyncStackTrace']
>

const inPhase = (phase: string) => ({
  type: 'request',
  phase,
  route: '/orders/new',
})

/** Says what ran and for which route, or why it is not known. */
function answerOf(
  pause: Parameters<typeof executionOfTurbopackServerPause>[0],
): string {
  const answer = executionOfTurbopackServerPause(pause)
  return answer.kind === 'execution'
    ? `${answer.execution} of ${answer.route ?? 'an unknown route'}${answer.isUnconfirmed ? ', unconfirmed' : ''}`
    : answer.reason
}

// Value: protects=a helper that a render, an action and a route handler share is named by who called it; fails_when=the layer or Next's store decides alone, so a route handler reads as a Server Action; no_claim=proxy and Pages Router
test('one helper called by a render, an action and a route handler is told apart by its caller', () => {
  // Arrange
  const pauses = [
    {
      turbopackLayer: 'app-rsc',
      callFrames: [HELPER, { functionName: 'OrdersPage', url: CHUNK }, RENDER],
      store: inPhase('render'),
    },
    {
      turbopackLayer: 'app-ssr',
      callFrames: [HELPER, { functionName: 'OrderForm', url: CHUNK }, RENDER],
      store: inPhase('render'),
    },
    {
      turbopackLayer: 'app-rsc',
      callFrames: [HELPER, { functionName: 'createOrder', url: CHUNK }, ACTION],
      store: inPhase('action'),
    },
    {
      turbopackLayer: 'app-route',
      callFrames: [HELPER, { functionName: 'POST', url: CHUNK }, ROUTE],
      store: inPhase('action'),
    },
  ]
  // Act
  const answers = pauses.map(answerOf)
  // Assert
  assert.deepEqual(answers, [
    'server-render of /orders/new',
    'server-render of /orders/new',
    'server-action of /orders/new',
    'route-handler of /orders/new',
  ])
})

// Value: protects=code behind an `await` is still known by its caller, and a render that follows an action is a render; fails_when=only the frames of the moment are read, or a caller further away wins over the nearest; no_claim=how deep the debugger keeps such frames
test('the nearest caller decides, also behind an await', () => {
  // Arrange
  const callFrames = [{ functionName: 'createOrder', url: CHUNK }, RESUMED]
  // Act
  const answers = [
    answerOf({
      turbopackLayer: 'app-rsc',
      callFrames,
      asyncStackTrace: {
        callFrames: [RESUMED],
        parent: { callFrames: [ACTION] },
      },
      store: inPhase('action'),
    }),
    answerOf({
      turbopackLayer: 'app-rsc',
      callFrames,
      asyncStackTrace: {
        callFrames: [RENDER],
        parent: { callFrames: [ACTION] },
      },
      store: inPhase('render'),
    }),
  ]
  // Assert
  assert.deepEqual(answers, [
    'server-action of /orders/new',
    'server-render of /orders/new',
  ])
})

// Value: protects=what is not proven to be a render, an action or a handler is named as unknown, with the reason; fails_when=a module's first run, work after the answer, a cache or a function of the learner's with Next's name counts as one of them; no_claim=what the learner reads
test('a pause that no caller of Next explains is unknown, with its reason', () => {
  // Arrange
  const rendering = {
    turbopackLayer: 'app-rsc',
    callFrames: [HELPER, RENDER],
    store: inPhase('render'),
  }
  // Act
  const answers = {
    firstRunOfItsModule: answerOf({
      ...rendering,
      callFrames: [HELPER, { functionName: 'module evaluation', url: CHUNK }],
    }),
    firstRunInNext15: answerOf({
      ...rendering,
      callFrames: [
        HELPER,
        { functionName: '', url: CHUNK },
        MODULE_LOAD,
        RENDER,
      ],
    }),
    nobodyKnown: answerOf({
      ...rendering,
      callFrames: [HELPER, RESUMED],
      store: undefined,
    }),
    ownFunctionOfThatName: answerOf({
      ...rendering,
      callFrames: [HELPER, { ...RENDER, url: CHUNK }],
      store: undefined,
    }),
    frameWithoutAddress: answerOf({
      ...rendering,
      callFrames: [HELPER, { functionName: 'renderFunctionComponent' }],
      store: undefined,
    }),
    forACache: answerOf({
      ...rendering,
      store: { ...inPhase('render'), type: 'cache' },
    }),
    // A function with "use cache" runs from a function of Next's that is not known.
    inUseCache: answerOf({
      ...rendering,
      callFrames: [HELPER, RESUMED],
      store: { ...inPhase('render'), type: 'cache' },
    }),
    afterTheAnswer: answerOf({ ...rendering, store: inPhase('after') }),
    longAfterTheAnswer: answerOf({
      ...rendering,
      callFrames: [HELPER, RESUMED],
      store: inPhase('after'),
    }),
    otherLayer: answerOf({ ...rendering, turbopackLayer: 'app-client' }),
  }
  // Assert
  assert.deepEqual(answers, {
    firstRunOfItsModule: 'module-loading',
    firstRunInNext15: 'module-loading',
    nobodyKnown: 'caller-unknown',
    ownFunctionOfThatName: 'caller-unknown',
    frameWithoutAddress: 'caller-unknown',
    forACache: 'not-for-a-request',
    inUseCache: 'not-for-a-request',
    afterTheAnswer: 'phase-differs',
    longAfterTheAnswer: 'caller-unknown',
    otherLayer: 'layer-differs',
  })
})

// Value: protects=the line after a long loop with an await in it, such as one that saves a streamed answer, pauses; fails_when=Next's function has to stand on the stack, of which the debugger keeps 32 across an await; seam=measured with 40 awaits in Next 15.5.9 to 16.6.0-canary.41, 2027-01-01
test('code behind so many awaits that its caller is lost is known by its store and its layer', () => {
  // Arrange
  const lost = { callFrames: [HELPER, RESUMED], asyncStackTrace: awaited() }
  // Act
  const answers = [
    answerOf({
      ...lost,
      turbopackLayer: 'app-rsc',
      store: inPhase('render'),
    }),
    answerOf({
      ...lost,
      turbopackLayer: 'app-rsc',
      store: inPhase('action'),
    }),
    answerOf({
      ...lost,
      turbopackLayer: 'app-route',
      store: inPhase('action'),
    }),
    answerOf({
      ...lost,
      turbopackLayer: 'middleware',
      store: inPhase('render'),
    }),
  ]
  // Assert
  assert.deepEqual(answers, [
    'server-render of /orders/new',
    'server-action of /orders/new',
    'route-handler of /orders/new',
    'caller-unknown',
  ])
})

// Value: protects=background work that a page starts is not shown as the drawing of the page: Next's stores answer there as well; fails_when=a stack without a caller is taken for one that lost it; seam=what Node 24.24 gives with js-debug's 32 stacks (measured 2027-01-01)
test('a timer, an event and work of its own that a page started are no drawing of it', () => {
  // Arrange
  const internal = (functionName: string, script: string) => ({
    functionName,
    url: `node:${script}`,
  })
  const started = [
    {
      callFrames: [HELPER, internal('listOnTimeout', 'internal/timers')],
      asyncStackTrace: { ...awaited(), description: 'Timeout' },
    },
    {
      callFrames: [HELPER, internal('processImmediate', 'internal/timers')],
      asyncStackTrace: { ...awaited(), description: 'Immediate' },
    },
    {
      callFrames: [HELPER, internal('emit', 'events')],
      asyncStackTrace: { ...awaited(), description: 'HTTPCLIENTREQUEST' },
    },
    {
      callFrames: [HELPER, RESUMED],
      asyncStackTrace: { ...awaited(), description: 'Promise.then' },
    },
    // A timer's own function that awaited a few times: the chain is whole, and shows the timer.
    {
      callFrames: [HELPER, RESUMED],
      asyncStackTrace: {
        description: 'await',
        callFrames: [RESUMED],
        parent: {
          description: 'await',
          callFrames: [internal('listOnTimeout', 'internal/timers')],
          parent: { description: 'Timeout', callFrames: [HELPER] },
        },
      },
    },
    // The same once the runtime threw the oldest stack away.
    {
      callFrames: [HELPER, RESUMED],
      asyncStackTrace: {
        description: 'await',
        callFrames: [internal('listOnTimeout', 'internal/timers')],
      },
    },
    // Work that was put off to the next tick, and awaited since.
    {
      callFrames: [HELPER, RESUMED],
      asyncStackTrace: {
        description: 'await',
        callFrames: [RESUMED],
        parent: { description: 'TickObject', callFrames: [HELPER] },
      },
    },
    // An event that is delivered between two ticks.
    { callFrames: [HELPER, internal('emit', 'events'), RESUMED] },
    // Another function of Next's.
    {
      callFrames: [
        HELPER,
        { functionName: 'resolveMetadata', url: RENDER.url },
        RESUMED,
      ],
    },
  ]
  // Act
  const answers = started.map((stacks) =>
    answerOf({
      ...stacks,
      turbopackLayer: 'app-rsc',
      store: inPhase('render'),
    }),
  )
  // Assert
  assert.deepEqual(answers, [
    'caller-unknown',
    'caller-unknown',
    'caller-unknown',
    'caller-unknown',
    'caller-unknown',
    'caller-unknown',
    'caller-unknown',
    'caller-unknown',
    'caller-unknown',
  ])
})

// Value: protects=a slow part of a page pauses also where the learner read another stop for a minute meanwhile, or the application is a busy one: V8 has then thrown away the stack in which Next stands; fails_when=a chain without Next's function counts as whole because it is short or empty; seam=the three forms were seen in Node 24.24 with 400,000 stacks made beside the wait, the first one in VS Code with Next 16.5.3 (2027-01-01)
test('code whose stacks the runtime threw away is known by its store and its layer, and not confirmed', () => {
  // Arrange
  const cut = [
    {
      callFrames: [HELPER, RESUMED],
      asyncStackTrace: { description: 'await', callFrames: [RESUMED] },
    },
    { callFrames: [HELPER, RESUMED] },
    {
      callFrames: [HELPER],
      asyncStackTrace: {
        description: 'await',
        callFrames: [],
        parent: {
          description: 'Promise.then',
          callFrames: [HELPER, { ...RESUMED, functionName: 'runNextTicks' }],
        },
      },
    },
  ]
  // Act
  const answers = cut.map((stacks) =>
    answerOf({
      ...stacks,
      turbopackLayer: 'app-rsc',
      store: inPhase('render'),
    }),
  )
  const others = {
    action: answerOf({
      ...cut[0]!,
      turbopackLayer: 'app-rsc',
      store: inPhase('action'),
    }),
    // No word of its pause could say that it is not confirmed.
    routeHandler: answerOf({
      ...cut[0]!,
      turbopackLayer: 'app-route',
      store: inPhase('action'),
    }),
    outsideAnyRequest: answerOf({
      ...cut[0]!,
      turbopackLayer: 'app-rsc',
      store: undefined,
    }),
  }
  // Assert
  assert.deepEqual(answers, [
    'server-render of /orders/new, unconfirmed',
    'server-render of /orders/new, unconfirmed',
    'server-render of /orders/new, unconfirmed',
  ])
  assert.deepEqual(others, {
    action: 'server-action of /orders/new, unconfirmed',
    routeHandler: 'caller-unknown',
    outsideAnyRequest: 'caller-unknown',
  })
})

// Value: protects=a stop on a busy machine is shown although Next's store did not answer in time, as on webpack; fails_when=the hit goes on, and the learner reads that nobody known called the line although Next's function stands below it
test('a caller of Next names what ran where its store did not answer', () => {
  // Act
  const answers = [
    answerOf({
      turbopackLayer: 'app-rsc',
      callFrames: [HELPER, RENDER],
      store: undefined,
    }),
    answerOf({
      turbopackLayer: 'app-client',
      callFrames: [HELPER, RENDER],
      store: undefined,
    }),
  ]
  // Assert
  assert.deepEqual(answers, [
    'server-render of an unknown route',
    'layer-differs',
  ])
})

// Value: protects=Next's stores are asked through the main module, for the kind, the phase and the route alone; fails_when=a chunk without a `require`, or a page with a variable called `process`, answers nothing, or a header or a cookie of the request leaves the server; no_claim=versions whose stores have other names
test("Next's stores give the kind, the phase and the route of what runs", () => {
  // Arrange
  const folder = 'next/dist/server/app-render'
  const askWith = (unit: unknown, work: unknown): string => {
    const modules: Record<string, unknown> = {
      [`${folder}/work-unit-async-storage.external.js`]: {
        workUnitAsyncStorage: { getStore: () => unit },
      },
      [`${folder}/work-async-storage.external.js`]: {
        workAsyncStorage: { getStore: () => work },
      },
    }
    const process = { mainModule: { require: (id: string) => modules[id] } }
    // A page can have a variable of that name, which stands nearer than the runtime's.
    const inThePage = `(() => { const process = 7; return ${TURBOPACK_STORE_EXPRESSION} })()`
    return `'${String(runInNewContext(inThePage, { process }))}'`
  }
  // Act
  const answers = [
    askWith(
      { type: 'request', phase: 'action', cookies: 'session=secret' },
      { route: '/my orders/[id]' },
    ),
    askWith(undefined, undefined),
    `'${String(runInNewContext(TURBOPACK_STORE_EXPRESSION, { process: {} }))}'`,
  ]
  // Assert
  assert.equal(answers[0], "'request action /my orders/[id]'")
  assert.deepEqual(answers.map(turbopackStoreOf), [
    { type: 'request', phase: 'action', route: '/my orders/[id]' },
    undefined,
    undefined,
  ])
})

// Value: protects=a question about generateMetadata is answered as the drawing of its page, also behind an `await` of a helper it calls; fails_when=Next's tracer between the function and React's drawing hides the caller, and the hit reads as nobody's; seam=frames measured with Next 16.5.3 on a dynamic route, 2026-12-31
test('generateMetadata runs for the drawing of its page', () => {
  // Arrange
  const TRACE = {
    functionName: 'trace',
    url: 'file:///shop/.next/dev/server/chunks/ssr/node_modules_next_dist_1a._.js',
  }
  const store = { type: 'request', phase: 'render', route: '/guide/[name]' }
  const DRAWN = {
    callFrames: [
      { functionName: 'react_stack_bottom_frame', url: RENDER.url },
      RENDER,
    ],
  }
  // Act
  const answers = [
    answerOf({
      turbopackLayer: 'app-rsc',
      callFrames: [
        { functionName: 'generateMetadata', url: CHUNK },
        { functionName: '', url: TRACE.url },
        TRACE,
      ],
      asyncStackTrace: DRAWN,
      store,
    }),
    answerOf({
      turbopackLayer: 'app-rsc',
      callFrames: [HELPER, RESUMED],
      asyncStackTrace: {
        callFrames: [{ functionName: 'generateMetadata', url: CHUNK }, TRACE],
        parent: DRAWN,
      },
      store,
    }),
  ]
  // Assert
  assert.deepEqual(answers, [
    'server-render of /guide/[name]',
    'server-render of /guide/[name]',
  ])
})
