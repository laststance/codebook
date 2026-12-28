import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type { PhpHitVerdict } from '../laravelRunTypes'

import { consoleOf } from './utils/dapClientOf'
import { defer } from './utils/defer'
import {
  PAUSE_FOR_POST,
  type PhpRequestHarness,
  STAMPS,
  startPhpRequestServer,
  STORE,
} from './utils/phpRequestHarness'
import { untilTrue } from './utils/untilTrue'

const HOME = '/shop/app/Http/Controllers/HomeController.php'
const BEFORE_OPERATION: PhpHitVerdict = {
  action: 'pass',
  reason: 'before-operation',
}

/** What the editor calls its one thread. */
async function threadNameOf({ dap }: PhpRequestHarness): Promise<string> {
  const { threads } =
    await dap.request<DebugProtocol.ThreadsResponse['body']>('threads')
  return threads.map(({ id, name }) => `${id} ${name}`).join(', ')
}

// Value: protects=the learner's press pauses in the PHP that serves it, and the editor and the page's run hear which request that is; fails_when=the pause, its breakpoint, its request, its stack or its thread is missing or wrong; no_claim=real PHP (phpRequestOnPhp.test.ts).
test('the request of the page pauses at a declared stop and is named', async (context) => {
  // Arrange
  const harness = await startPhpRequestServer(context)
  const { server, connectRequest, stopped } = harness
  const nameBefore = await threadNameOf(harness)
  const php = await connectRequest()

  // Act
  php.breakAt(STORE, 33, [
    { where: '{main}', path: '/shop/public/index.php', line: 20 },
  ])
  const body = await stopped(1)

  // Assert
  assert.deepEqual(body, {
    reason: 'breakpoint',
    hitBreakpointIds: [1],
    threadId: 1,
    allThreadsStopped: false,
  })
  assert.equal(nameBefore, '1 Laravel')
  assert.equal(await threadNameOf(harness), '1 Laravel POST /orders')
  assert.equal(
    server.pausedRequest?.fact.sentence,
    'This PHP code ran for the page’s POST /orders.',
  )
  assert.deepEqual(
    server.paused?.frames.map(({ name }) => name),
    ['Shop\\Cart->total', '{main}'],
  )
})

// Value: protects=the application never notices the header by which Codebook knows a request, and the cookies, the tokens and the password it brings are hidden before a line of it runs; fails_when=PHP is told to go on before the header is gone or before one of them is known as a secret, or a short cookie or a plain member blanks an ordinary word; no_claim=`getallheaders()`, which PHP fills from the raw request (phpRequestOnPhp.test.ts).
test('the mark of a request is taken away and its secrets are hidden before the application runs', async (context) => {
  // Arrange
  const { told, connect } = await startPhpRequestServer(context)
  const sent = 'shop-visit=a-session-of-the-learner; theme=dark'
  const pass = 'the-pass-of-a-reader'
  const mark = 'the-mark-of-the-form'

  // Act
  const php = await connect({
    request: {
      stamp: STAMPS[0],
      cookies: {
        'shop-visit': 'a-session-of-the-learner',
        theme: 'dark',
        reading: '店内で読むセッションの値、十八文字だ',
      },
      headers: {
        HTTP_COOKIE: sent,
        HTTP_AUTHORIZATION: `Bearer ${pass}`,
        HTTP_X_XSRF_TOKEN: 'sealed%3D%3D',
        HTTP_ACCEPT_LANGUAGE: 'ja,en;q=0.8',
      },
      members: {
        _token: mark,
        password_confirmation: 'tea on the porch',
        // Hidden everywhere, it would blank the name of each `$password`.
        current_password: 'password',
        title: 'an evening in autumn',
      },
    },
  })
  await untilTrue(() => php.runsBy, 'the request goes on')

  // Assert
  const names = php.commands.map(({ name }) => name)
  assert.deepEqual(names, [
    'feature_set',
    'feature_set',
    'feature_set',
    'feature_set',
    'feature_set',
    'eval',
    'breakpoint_set',
    'run',
  ])
  assert.match(
    php.commands[5]!.data,
    /unset\(\$_SERVER\['HTTP_X_CODEBOOK_REQUEST'\]\);/,
  )
  assert.deepEqual(told.order, [
    [
      'secrets codebook-request-1111',
      'a-session-of-the-learner',
      '店内で読むセッションの値、十八文字だ',
      'the-pass-of-a-reader the-pass-of-a-reader',
      'sealed%3D%3D sealed==',
      'the-mark-of-the-form',
      'tea on the porch',
    ].join(' '),
    'followed codebook-request-1111',
  ])
})

// Value: protects=whatever is not the page's own request runs on at once, without a debugger and without a chance to pause: an icon, another tab, another program, a command that the application starts; fails_when=one of them gets a breakpoint, stays where it is, or only loses its connection, for Xdebug then connects a second time; no_claim=how long PHP takes for it.
for (const [what, request, followed] of [
  ['without a mark', {}, []],
  [
    'with a mark that this run did not give',
    { stamp: 'codebook-request-9' },
    ['followed codebook-request-9'],
  ],
  [
    'that is a command of the application',
    { stamp: STAMPS[0], sapi: 'cli' },
    [],
  ],
] as const)
  test(`a request ${what} runs on without a debugger`, async (context) => {
    // Arrange
    const { told, dap, connect } = await startPhpRequestServer(context)

    // Act
    const php = await connect({ request })
    await untilTrue(() => php.isClosed, 'the debugger let it go')

    // Assert
    assert.deepEqual(php.breakpointPlaces, [])
    assert.equal(php.runsBy, undefined)
    assert.equal(php.commands.at(-1)?.name, 'detach')
    assert.deepEqual(
      told.order.filter((entry) => entry.startsWith('followed')),
      followed,
    )
    assert.deepEqual(consoleOf(dap), [])
  })

// Value: protects=no other program of the machine is debugged or answers in PHP's place; fails_when=one of these connections gets a command; no_claim=how the token is compared (phpProcesses.test.ts).
test('a connection of another program gets no command', async (context) => {
  // Arrange
  const { connect, told } = await startPhpRequestServer(context)

  // Act
  const refused = [
    await connect({ session: undefined, request: { stamp: STAMPS[0] } }),
    // It names the run's token and stands in another process group.
    await connect({ processId: process.pid, request: { stamp: STAMPS[0] } }),
  ]
  await untilTrue(
    () => refused.every(({ isClosed }) => isClosed),
    'the refusal',
  )

  // Assert
  assert.deepEqual(
    refused.map(({ commands }) => commands),
    [[], []],
  )
  assert.deepEqual(told.order, [])
})

// Value: protects=one worker serves request after request, and each is a request of its own: a poll before the press runs over the line and is counted, the press pauses; fails_when=the second connection of a process is refused, the poll pauses, or the stop is spent on it; no_claim=how the page's run tells the two apart.
test('a request that was sent before the press runs over the stop, and the press pauses there', async (context) => {
  // Arrange
  const { server, connectRequest, stopped } = await startPhpRequestServer(
    context,
    {
      judgeHit: async ({ stamp }) =>
        stamp === STAMPS[0] ? BEFORE_OPERATION : PAUSE_FOR_POST,
    },
  )
  const poll = await connectRequest()
  poll.breakAt(STORE, 33)
  await untilTrue(() => poll.runsBy, 'the poll goes on')
  poll.stopping()
  await untilTrue(() => poll.runsBy, 'the poll ends')
  poll.die()

  // Act
  const press = await connectRequest({ stamp: STAMPS[1] })
  press.breakAt(STORE, 33)
  await stopped(1)

  // Assert
  assert.deepEqual(server.passedHits(0), { 'before-operation': 1 })
  assert.equal(server.paused?.stopIndex, 0)
})

// Value: protects=the learner reads how many requests ran the line before their press, and a poll that runs it in a loop is one request and quick; fails_when=each run of the line counts, or PHP stands there again after it was let go; no_claim=how long PHP takes for a loop (phpRequestSecretsOnPhp.test.ts).
test('a request that runs over the stop pauses there no more and counts once', async (context) => {
  // Arrange
  const { server, connectRequest, stopped } = await startPhpRequestServer(
    context,
    {
      judgeHit: async ({ stamp }) =>
        stamp === STAMPS[0] ? BEFORE_OPERATION : PAUSE_FOR_POST,
    },
  )
  const poll = await connectRequest()

  // Act
  poll.breakAt(STORE, 33)
  await untilTrue(() => poll.runsBy, 'the poll goes on')
  const press = await connectRequest({ stamp: STAMPS[1] })
  press.breakAt(STORE, 33)
  await stopped(1)

  // Assert
  assert.deepEqual(poll.breakpointPlaces, [])
  assert.deepEqual(server.passedHits(0), { 'before-operation': 1 })
  assert.equal(server.paused?.stopIndex, 0)
})

// Value: protects=a request that the browser gives up while its hit is judged leaves its stop to the next one, and the run knows that no values come; fails_when=the run is told nothing and waits for them, or the stop is taken; no_claim=what the run says of the stop then (laravelRun.test.ts).
test('a request that ends while it is judged gives its stop back', async (context) => {
  // Arrange
  const verdict = defer<PhpHitVerdict>()
  const { server, dap, told, connectRequest, stopped, serverHasHeard } =
    await startPhpRequestServer(context, { judgeHit: () => verdict.promise })
  const gone = await connectRequest()
  gone.breakAt(STORE, 33)
  await untilTrue(() => told.order.includes(`judge 0 ${STAMPS[0]}`), 'the hit')

  // Act
  gone.die()
  await untilTrue(() => gone.isClosed, 'the request ended')
  await serverHasHeard()
  verdict.resolve(PAUSE_FOR_POST)
  await untilTrue(
    () => told.order.includes(`dropped 0 ${STAMPS[0]}`),
    'the run hears of it',
  )
  const next = await connectRequest({ stamp: STAMPS[1] })
  next.breakAt(STORE, 33)
  await stopped(1)

  // Assert
  assert.equal(server.paused?.stopIndex, 0)
  assert.deepEqual(server.passedHits(0), {})
  assert.equal(dap.bodiesOf('stopped').length, 1)
  assert.deepEqual(
    told.order.filter((entry) => entry.startsWith('dropped')),
    [`dropped 0 ${STAMPS[0]}`],
  )
})

// Value: protects=the token of the learner's session is hidden in `$csrf = csrf_token()` at the first value they see, at a stop and after a step that starts the session; fails_when=the run is not told of it before the pause; no_claim=where Laravel keeps it (phpRequestSecretsOnPhp.test.ts).
test('what the session keeps is hidden before the learner sees a value', async (context) => {
  // Arrange
  const { dap, told, connectRequest, stopped } =
    await startPhpRequestServer(context)
  const php = await connectRequest()
  php.keptSecrets = ['the-token-of-the-session']

  // Act
  php.breakAt(STORE, 33)
  await stopped(1)
  const atTheStop = told.order.slice(-2)
  php.keptSecrets = ['the-token-after-the-step']
  await dap.request('next', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'the step')
  php.breakAt(STORE, 34)
  await stopped(2)

  // Assert
  assert.deepEqual(atTheStop, [
    `judge 0 ${STAMPS[0]}`,
    'secrets the-token-of-the-session',
  ])
  assert.equal(told.order.at(-1), 'secrets the-token-after-the-step')
})

// Value: protects=one stop is one pause: neither the next statement of its line nor a later request stands there again; fails_when=PHP goes on with the breakpoint, or the next request gets it; no_claim=a request that has the breakpoint already (next test).
test('a stop that was shown pauses nobody any more', async (context) => {
  // Arrange
  const { dap, connectRequest, stopped } = await startPhpRequestServer(context)
  const php = await connectRequest()
  php.breakAt(STORE, 33)
  await stopped(1)

  // Act
  await dap.request('continue', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'the request goes on')
  const next = await connectRequest({ stamp: STAMPS[1] })

  // Assert
  assert.deepEqual(php.breakpointPlaces, [])
  assert.deepEqual(next.breakpointPlaces, [])
})

// Value: protects=two workers that reach the line at the same moment give one pause, of the request that is judged first; fails_when=both stand, because the stop was free while each was judged; no_claim=which of two requests the learner meant.
test('two workers at one line at once give one pause', async (context) => {
  // Arrange
  const verdict = defer<PhpHitVerdict>()
  const { server, dap, told, connectRequest, stopped, otherProcesses } =
    await startPhpRequestServer(context, { judgeHit: () => verdict.promise })
  const first = await connectRequest({ processId: otherProcesses[0]! })
  const second = await connectRequest({
    stamp: STAMPS[1],
    processId: otherProcesses[1]!,
  })
  first.breakAt(STORE, 33)
  await untilTrue(() => told.order.includes(`judge 0 ${STAMPS[0]}`), 'one hit')
  second.breakAt(STORE, 33)
  await untilTrue(() => told.order.includes(`judge 0 ${STAMPS[1]}`), 'two hits')

  // Act
  verdict.resolve(PAUSE_FOR_POST)
  await stopped(1)
  await untilTrue(() => second.runsBy, 'the second worker goes on')

  // Assert
  assert.equal(first.runsBy, undefined)
  assert.equal(server.pausedRequest?.stamp, STAMPS[0])
  assert.deepEqual(server.passedHits(0), { 'after-retired': 1 })
  assert.equal(dap.bodiesOf('stopped').length, 1)
})

// Value: protects=two requests of one press stand at two stops, and the learner sees one after the other, each with its own request; fails_when=both are shown at once, the second is lost, or Continue lets both go; no_claim=in which order the application answers.
test('a second request waits at its stop until the first one went on', async (context) => {
  // Arrange
  const harness = await startPhpRequestServer(context, {
    stops: [
      { index: 0, realPath: STORE, line: 33 },
      { index: 1, realPath: HOME, line: 12 },
    ],
    judgeHit: async ({ stopIndex }) => ({
      action: 'pause',
      request: {
        state: 'attributed',
        method: stopIndex === 0 ? 'POST' : 'GET',
        path: stopIndex === 0 ? '/orders' : '/home',
        operation: 3,
        basis: 'server-request',
        sentence: 'It ran for the page.',
      },
    }),
  })
  const { dap, told, connectRequest, stopped, otherProcesses } = harness
  const post = await connectRequest({ processId: otherProcesses[0]! })
  const get = await connectRequest({
    stamp: STAMPS[1],
    processId: otherProcesses[1]!,
  })

  // Act
  post.breakAt(STORE, 33)
  await stopped(1)
  get.breakAt(HOME, 12)
  await untilTrue(() => told.order.includes(`judge 1 ${STAMPS[1]}`), 'the GET')
  await harness.serverHasHeard()
  const shownFirst = await threadNameOf(harness)
  const pausesBefore = dap.bodiesOf('stopped').length
  await dap.request('continue', { threadId: 1 })
  await stopped(2)
  await untilTrue(() => post.runsBy, 'the POST goes on')

  // Assert
  assert.equal(shownFirst, '1 Laravel POST /orders')
  assert.equal(pausesBefore, 1)
  assert.equal(await threadNameOf(harness), '1 Laravel GET /home')
  assert.equal(get.runsBy, undefined)
})

// Value: protects=a stop that the page's run gave up pauses no request, wherever that request is: on its way, being judged, or behind another pause; fails_when=the learner is shown a stop the run said was not reached, or that request stands for ever; no_claim=when a run gives a stop up.
for (const [where, isJudged] of [
  ['on its way to the line', false],
  ['while it is judged', true],
] as const)
  test(`a stop given up ${where} lets the request run on`, async (context) => {
    // Arrange
    const verdict = defer<PhpHitVerdict>()
    const { server, dap, told, connectRequest } = await startPhpRequestServer(
      context,
      { judgeHit: () => verdict.promise },
    )
    const php = await connectRequest()
    const reach = async (): Promise<void> => {
      php.breakAt(STORE, 33)
      if (isJudged)
        await untilTrue(
          () => told.order.includes(`judge 0 ${STAMPS[0]}`),
          'the judge',
        )
    }

    // Act
    if (isJudged) await reach()
    server.retire(0)
    verdict.resolve(PAUSE_FOR_POST)
    if (!isJudged) await reach()
    await untilTrue(() => php.runsBy, 'the request goes on')

    // Assert
    assert.deepEqual(server.passedHits(0), { 'after-retired': 1 })
    assert.equal(dap.bodiesOf('stopped').length, 0)
    assert.deepEqual(php.breakpointPlaces, [])
  })

// Value: protects=the same for a request that waits behind the shown pause: nobody will show it, so it must not hold the page; fails_when=it stays, or the shown pause goes with it; no_claim=nothing more.
test('a stop given up behind another pause lets its request run on, and the shown one stays', async (context) => {
  // Arrange
  const { server, told, connectRequest, stopped, serverHasHeard } =
    await startPhpRequestServer(context, {
      stops: [
        { index: 0, realPath: STORE, line: 33 },
        { index: 1, realPath: HOME, line: 12 },
      ],
    })
  const shown = await connectRequest()
  const waiting = await connectRequest({ stamp: STAMPS[1] })
  shown.breakAt(STORE, 33)
  await stopped(1)
  waiting.breakAt(HOME, 12)
  await untilTrue(() => told.order.includes(`judge 1 ${STAMPS[1]}`), 'the hit')
  await serverHasHeard()

  // Act
  server.retire(1)
  server.retire(0)
  await untilTrue(() => waiting.runsBy, 'the waiting request goes on')

  // Assert
  assert.equal(shown.runsBy, undefined)
  assert.equal(server.paused?.stopIndex, 0)
  assert.deepEqual(server.passedHits(1), { 'after-retired': 1 })
})

// Value: protects=the learner's own breakpoint in PHP does not end the page's run by a pause it did not ask for, and the editor says why it stays empty; fails_when=PHP gets it, or it reads as one that waits for its file; no_claim=a breakpoint in the page's own modules, which js-debug has.
test('a breakpoint of the learner’s own is declined with a sentence', async (context) => {
  // Arrange
  const { dap, connectRequest } = await startPhpRequestServer(context)

  // Act
  const { breakpoints } = await dap.request<
    DebugProtocol.SetBreakpointsResponse['body']
  >('setBreakpoints', {
    source: { path: STORE },
    breakpoints: [{ line: 33 }, { line: 40 }, { line: 41, condition: '$a' }],
  })
  const php = await connectRequest()

  // Assert
  const message = "In a page's run PHP pauses at the declared stops only."
  assert.deepEqual(breakpoints, [
    { id: 1, verified: true, line: 33 },
    { id: 2, verified: false, line: 40, message },
    { id: 3, verified: false, line: 41, message },
  ])
  assert.deepEqual(php.breakpointPlaces, ['OrderController.php:33'])
})

// Value: protects=a stop whose line the learner clicks away and marks again still pauses the page's request, as the help says of a breakpoint on that line; fails_when=PHP does not get it back, the editor shows it as waiting although PHP has it, or the pause names an id that the editor's session does not know the stop by; no_claim=a line they leave without a breakpoint
test('a stop’s line that the learner marked again still pauses the request at the stop', async (context) => {
  // Arrange
  const { dap, server, connectRequest, stopped } =
    await startPhpRequestServer(context)
  const source = { path: STORE }
  await dap.request('setBreakpoints', { source, breakpoints: [] })

  // Act
  const { breakpoints } = await dap.request<
    DebugProtocol.SetBreakpointsResponse['body']
  >('setBreakpoints', { source, breakpoints: [{ line: 33 }] })
  const php = await connectRequest()
  php.load(STORE)
  php.breakAt(STORE, 33)
  const { hitBreakpointIds } = await stopped(1)

  // Assert
  assert.equal(
    breakpoints[0]?.message,
    'PHP takes this breakpoint at its next pause.',
  )
  assert.deepEqual(dap.bodiesOf('breakpoint'), [
    { reason: 'changed', breakpoint: { id: 2, verified: true, line: 33 } },
  ])
  assert.deepEqual(php.breakpointPlaces, ['OrderController.php:33'])
  assert.deepEqual(hitBreakpointIds, [1])
  assert.equal(server.paused?.stopIndex, 0)
})

// Value: protects=a learner who marked a stop's line again is told when the application runs other code than the file, and is shown no line that did not run; fails_when=only the stop's first breakpoint is checked against the copy; no_claim=how the copy came to differ
test('a stop’s line that was marked again is taken back when a copy of the file holds other code', async (context) => {
  // Arrange
  const copy = '/shop/storage/copies/1f3870be.php'
  const { dap, connectRequest } = await startPhpRequestServer(context, {
    copies: {
      copiesOf: (path, line) => (path === STORE ? [{ path: copy, line }] : []),
      sourceOf: (place) => place,
    },
  })
  const source = { path: STORE }
  await dap.request('setBreakpoints', { source, breakpoints: [] })
  await dap.request('setBreakpoints', { source, breakpoints: [{ line: 33 }] })
  const php = await connectRequest()

  // Act
  php.load(copy)
  php.breakAt(copy, 33)
  await untilTrue(() => php.runsBy, 'PHP goes on')

  // Assert
  assert.deepEqual(
    dap
      .bodiesOf<DebugProtocol.BreakpointEvent['body']>('breakpoint')
      .map(({ breakpoint }) => [breakpoint.verified, breakpoint.message]),
    [
      [
        false,
        'The application runs a copy of OrderController.php that holds other code than the file, so line 33 cannot be shown as it runs. This stop is not shown.',
      ],
    ],
  )
  assert.deepEqual(dap.bodiesOf('stopped'), [])
  assert.deepEqual(php.breakpointPlaces, [])
})

// Value: protects=a stop pauses the request that reaches it although Xdebug refused it in others, and the learner reads once that a request ran past it; fails_when=the refusal of one request takes the stop from the next one, or from the one that has it; no_claim=why Xdebug refuses a line
test('a stop that one request could not take pauses the next one', async (context) => {
  // Arrange
  const { dap, server, connectRequest, stopped } =
    await startPhpRequestServer(context)

  // Act
  const without = await connectRequest({ refusedLine: 33 })
  const taking = await connectRequest({ stamp: STAMPS[1] })
  await connectRequest({ stamp: STAMPS[2], refusedLine: 33 })
  taking.breakAt(STORE, 33)
  const { hitBreakpointIds } = await stopped(1)

  // Assert
  assert.deepEqual(without.breakpointPlaces, [])
  assert.deepEqual(taking.breakpointPlaces, ['OrderController.php:33'])
  assert.deepEqual(hitBreakpointIds, [1])
  assert.equal(server.paused?.stopIndex, 0)
  assert.deepEqual(consoleOf(dap), [
    "PHP's Xdebug did not take the breakpoint on line 33 of OrderController.php: breakpoint could not be set. This PHP process runs past that line.",
  ])
})

// Value: protects=the page's run holds its keys from the moment PHP stands, not only once somebody asks whose request it is; fails_when=PHP stands at a line, is asked for its calls, and the run is told that nothing stands; no_claim=what the run does meanwhile (typedTextRun.test.ts)
test('a request counts as standing while PHP is still asked for its calls', async (context) => {
  // Arrange
  const verdict = defer<PhpHitVerdict>()
  const { server, told, connectRequest, stopped } = await startPhpRequestServer(
    context,
    { judgeHit: () => verdict.promise },
  )
  const php = await connectRequest()
  const answerCalls = php.holdCalls()

  // Act
  const beforeHit = server.isJudgingBreak
  php.breakAt(STORE, 33)
  await untilTrue(() => php.isAskedForCalls, 'PHP is asked for its calls')
  const whileAsked = [server.isJudgingBreak, ...told.order.slice(-1)]
  answerCalls()
  await untilTrue(() => told.order.includes(`judge 0 ${STAMPS[0]}`), 'the hit')
  const whileJudged = server.isJudgingBreak
  verdict.resolve(PAUSE_FOR_POST)
  await stopped(1)

  // Assert
  assert.equal(beforeHit, false)
  assert.deepEqual(whileAsked, [true, `followed ${STAMPS[0]}`])
  assert.equal(whileJudged, true)
  assert.equal(server.isJudgingBreak, false)
})

// Value: protects=a program that calls `xdebug_break()` itself is not paused by it; fails_when=the page's run ends at a pause nobody asked for; no_claim=nothing more.
test('a break of the application’s own is no pause', async (context) => {
  // Arrange
  const { server, told, connectRequest } = await startPhpRequestServer(context)
  const php = await connectRequest()

  // Act
  php.breakAt(HOME, 5)
  await untilTrue(() => php.runsBy, 'the request goes on')

  // Assert
  assert.equal(server.paused, undefined)
  assert.equal(
    told.order.some((entry) => entry.startsWith('judge')),
    false,
  )
  assert.deepEqual(server.passedHits(0), {})
})

// Value: protects=a step by the editor's own buttons ends in a pause the page's run can see, which it ends at; fails_when=PHP runs on unseen behind the step; no_claim=what the run does then.
test('a step of the learner’s is a pause without a stop', async (context) => {
  // Arrange
  const { server, dap, connectRequest, stopped } =
    await startPhpRequestServer(context)
  const php = await connectRequest()
  php.breakAt(STORE, 33)
  await stopped(1)

  // Act
  await dap.request('next', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'the step')
  php.breakAt(STORE, 34)
  const { reason } = await stopped(2)

  // Assert
  assert.equal(reason, 'step')
  assert.equal(server.paused?.stopIndex, undefined)
  assert.equal(server.pausedRequest?.fact.state, 'attributed')
})
