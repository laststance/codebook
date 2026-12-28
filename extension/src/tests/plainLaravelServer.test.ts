import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'

import { StudyError } from '../errors'
import { isProcessGone } from '../utils/isProcessGone'
import { laravelViteHandleOf } from '../utils/laravelViteHandle'
import { ownedDevelopmentPortState } from '../utils/ownedDevelopmentPorts'

import { busyProcessStart, hangingProcessStart } from './utils/busyProcessStart'
import { laravelServer } from './utils/laravelServerHarness'
import { runFolders } from './utils/phpTestRunHarness'

/** The outcome of a promise: its value, or its error as code, reason and sentence. */
const outcomeOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.catch((error: unknown) =>
    error instanceof StudyError
      ? `${error.code} ${String(error.details?.reason)}: ${error.message}`
      : String(error),
  )

// Value: protects=a server whose editor is killed is ended, because its process is written down before it serves anything, and the page finds the application at the address the adapter chose; fails_when=the entry page is asked before the record stands, or the project's own port is served; no_claim=PHP itself
test('PHP serves the application once its process is written down, and leaves nothing when it is stopped', async (context) => {
  // Arrange
  const run = await laravelServer(context)
  const { server, port, heard } = run

  // Act
  await server.start(context.signal)
  const answer = await server.answerOf('/say', context.signal)
  const processId = run.kept()?.processId ?? 0
  const claim = ownedDevelopmentPortState(port)
  const end = await server.stop()

  // Assert
  assert.equal(server.origin, `http://localhost:${port}`)
  assert.deepEqual(answer, { status: 200 })
  assert.equal(claim, 'running')
  assert.deepEqual(end, {})
  assert.deepEqual(heard, [
    'written down, then named to the launcher',
    `output the application says localhost:${port}`,
    'release',
  ])
  assert.equal(isProcessGone(processId), true)
  assert.deepEqual(runFolders(), [])
  assert.equal(ownedDevelopmentPortState(port), undefined)
})

// Value: protects=the run knows a guest is sent to the sign-in, and no token of a redirect is told; fails_when=the redirect is followed, its query is kept, or an address elsewhere passes for the application's; no_claim=which path is the sign-in
test('a redirect of the entry page is told by whose it is and its path alone', async (context) => {
  // Arrange
  const { server } = await laravelServer(context)
  await server.start(context.signal)

  // Act
  const own = await server.answerOf('/home', context.signal)
  const elsewhere = await server.answerOf('/out', context.signal)

  // Assert
  assert.deepEqual(own, {
    status: 302,
    location: { isOwn: true, path: '/login' },
  })
  assert.deepEqual(elsewhere, {
    status: 302,
    location: { isOwn: false, path: '/o' },
  })
})

// Value: protects=an application that forces https is told by that cause, and a guest's redirect there does not end the start by itself, since a member's page can be served over http; fails_when=the application's own address passes for a foreign one, or the question throws; no_claim=an application that forces it in its links alone
test('an entry page that leads to https is told by that cause', async (context) => {
  // Arrange
  const { server } = await laravelServer(context)
  await server.start(context.signal)

  // Act
  const answer = await server.answerOf('/secure', context.signal)

  // Assert
  assert.deepEqual(answer, {
    status: 302,
    location: { isOwn: false, path: '/secure', isOverHttps: true },
  })
})

// Value: protects=the learner reads of the error their page showed, not of a second refusal: asked for JSON, an application can answer a guest with 401 where the page failed with 500; fails_when=the words of the second answer stand beside the status of the first; no_claim=two errors with one status and two causes
test('an error page is not told with the words of another refusal', async (context) => {
  // Arrange
  const { server } = await laravelServer(context)
  await server.start(context.signal)

  // Act
  const answer = await server.answerOf('/fails-as-a-page', context.signal)

  // Assert
  assert.deepEqual(answer, { status: 500 })
})

// Value: protects=the run learns what a page answered a guest, whatever it is, and can name the exception without the application's password; fails_when=a refusal of a guest ends the start before the run asked whether the learner has a session, the exception is left out while Laravel names it, a secret in it is shown, whole or as far as a long message is told, or the values of the request that Laravel writes into the query are; no_claim=an application with APP_DEBUG off, which names nothing
test('an entry page that fails or is not there is told by its status and the application’s own words', async (context) => {
  // Arrange
  const { server } = await laravelServer(context)
  await server.start(context.signal)

  // Act
  const answers = [
    await server.answerOf('/boom', context.signal),
    await server.answerOf('/boom/far', context.signal),
    await server.answerOf('/boom/query', context.signal),
    await server.answerOf('/quiet', context.signal),
    await server.answerOf('/missing', context.signal),
  ]

  // Assert
  assert.deepEqual(answers, [
    {
      status: 500,
      exception: 'Illuminate\\Database\\QueryException: denied for [masked]',
    },
    {
      status: 500,
      exception: `Illuminate\\Database\\QueryException: ${'x'.repeat(480)}denied for [masked]`,
    },
    {
      status: 500,
      exception:
        'Illuminate\\Database\\QueryException: SQLSTATE[42501]: denied for [masked] (Connection: pgsql)',
    },
    { status: 500 },
    { status: 404 },
  ])
})

// Value: protects=the run ends at once with PHP's own sentence when another program took the port, and asks no page of that program; fails_when=the start waits for its whole time, or the other program's answer passes for the application's; no_claim=none
test('a port that another program took ends the start with what PHP says', async (context) => {
  // Arrange
  const run = await laravelServer(context, { mode: 'busy' })
  const other = createServer(() => assert.fail('the other program is asked'))
  await new Promise<void>((resolve) =>
    other.listen(run.port, '127.0.0.1', resolve),
  )
  context.after(() => other.close())

  // Act
  const started = await outcomeOf(run.server.start(context.signal))
  const end = await run.server.stop()

  // Assert
  assert.equal(
    started,
    `LARAVEL_SERVER_FAILED server-not-started: PHP's web server did not start on 127.0.0.1:${run.port}: [Mon Dec 28 00:22:51 2026] Failed to listen on 127.0.0.1:${run.port} (reason: Address already in use)`,
  )
  assert.deepEqual(end, {})
  assert.deepEqual(runFolders(), [])
})

// Value: protects=no server runs that nobody would end after a killed editor; fails_when=PHP is used although the launcher does not know it, or stays when the start is refused for it; no_claim=an editor that is killed in the milliseconds before the record
test('a server that cannot be named to the Vite launcher is not used, and ends', async (context) => {
  // Arrange
  let processId = 0
  const { server } = await laravelServer(context, {
    onKeep: async (leader) => {
      processId = leader.processId
      throw new Error('The launcher is not connected')
    },
  })

  // Act
  const started = await outcomeOf(server.start(context.signal))
  await server.stop()

  // Assert
  assert.equal(
    started,
    "LARAVEL_SERVER_FAILED server-not-started: PHP's web server was started, and Codebook could not write down which process it is (The launcher is not connected). A server that nobody knows would outlive a closed editor, so this one is not used. Start the run again.",
  )
  assert.equal(isProcessGone(processId), true)
})

// Value: protects=a page's run goes on on a Mac at full load, where the system said only after 5 s when PHP was started; fails_when=the start is asked for with the 3 s of a look at another window's process, so the run ended with "The system does not say when PHP was started."; no_claim=a system that takes more than 15 s
test('PHP serves the application although a busy system tells late when it was started', async (context) => {
  // Arrange: the launcher's own rule refuses a PHP without a start.
  const launcher = laravelViteHandleOf({
    send: (_command, onSent) => void onSent?.(null),
    outputTail: () => '',
  })
  const run = await laravelServer(context, {
    readStart: busyProcessStart(5_000),
    onKeep: (leader) => launcher.keepGroup(leader),
  })

  // Act
  const started = await outcomeOf(run.server.start(context.signal))
  const leader = run.kept()
  const answer = await outcomeOf(run.server.answerOf('/say', context.signal))

  // Assert
  assert.equal(started, undefined)
  assert.equal(leader?.startedAt, 'ps:Mon Dec 28 03:00:00 2026')
  assert.deepEqual(answer, { status: 200 })
})

// Value: protects=a learner who stops the run does not wait for a system that does not answer, and PHP is gone at once; fails_when=the stop waits for the query's 15 s, or the stopped start is told as a failure of PHP; no_claim=none
test('a stop does not wait for the system to tell when PHP was started', async (context) => {
  // Arrange
  const { readStart, asked } = hangingProcessStart()
  const byStop = await laravelServer(context, { readStart })
  const bySignal = hangingProcessStart()
  const cancelled = await laravelServer(context, {
    readStart: bySignal.readStart,
  })
  const run = new AbortController()

  // Act
  const stopped = outcomeOf(byStop.server.start(context.signal))
  await asked
  // A read that nobody can end has refused the start by the next turn.
  await nextTurn()
  const end = await byStop.server.stop()
  const aborted = outcomeOf(cancelled.server.start(run.signal))
  await bySignal.asked
  await nextTurn()
  run.abort(new Error('The run was cancelled.'))

  // Assert
  assert.deepEqual(end, {})
  assert.equal(await stopped, 'Error: The web server of the page was stopped.')
  assert.equal(await aborted, 'Error: The run was cancelled.')
  assert.deepEqual([byStop.kept(), cancelled.kept()], [undefined, undefined])
})

// Value: protects=an application that hangs ends the start with what both servers wrote; fails_when=the start waits forever, a stop has to wait for it, or a Vite is quoted that nobody started; no_claim=how long an application may take
test('an application that does not answer in time is told with the last words of its servers', async (context) => {
  // Arrange
  const silent = await laravelServer(context, {
    mode: 'silent',
    readyTimeoutMs: 300,
  })
  const hanging = await laravelServer(context, { readyTimeoutMs: 3_000 })
  const cut = await laravelServer(context)
  const stopped = await laravelServer(context, { mode: 'silent' })
  const alone = await laravelServer(context, {
    mode: 'silent',
    readyTimeoutMs: 300,
    from: 'public',
  })

  // Act
  const neverListens = await outcomeOf(silent.server.start(context.signal))
  const withoutVite = await outcomeOf(alone.server.start(context.signal))
  await hanging.server.start(context.signal)
  await hanging.server.answerOf('/say', context.signal)
  const neverAnswers = await outcomeOf(
    hanging.server.answerOf('/hang', context.signal),
  )
  await cut.server.start(context.signal)
  const brokenOff = await outcomeOf(cut.server.answerOf('/cut', context.signal))
  const starting = outcomeOf(stopped.server.start(context.signal))
  await stopped.server.stop()

  // Assert
  assert.equal(
    neverListens,
    'LARAVEL_SERVER_FAILED not-answered: Laravel did not answer within 0.3 seconds. PHP wrote: nothing. Vite wrote: VITE v8.3.8  ready in 412 ms.',
  )
  assert.equal(
    withoutVite,
    'LARAVEL_SERVER_FAILED not-answered: Laravel did not answer within 0.3 seconds. PHP wrote: nothing.',
  )
  assert.equal(
    neverAnswers,
    `LARAVEL_SERVER_FAILED not-answered: Laravel did not answer within 3 seconds. PHP wrote: the application says localhost:${hanging.port}. Vite wrote: VITE v8.3.8  ready in 412 ms.`,
  )
  assert.equal(
    brokenOff,
    'LARAVEL_SERVER_FAILED not-answered: Laravel ended the connection without an answer to the entry page. PHP wrote: nothing. Vite wrote: VITE v8.3.8  ready in 412 ms.',
  )
  assert.equal(await starting, 'Error: The web server of the page was stopped.')
})

// Value: protects=a page whose PHP died is told with PHP's last words, and the end the run itself asked for is no such news; fails_when=the run goes on without its server, or reports a failure when it is stopped; no_claim=what the page shows meanwhile
test('PHP that ends by itself is told once with its last lines, and one that is stopped is not', async (context) => {
  // Arrange
  const died = await laravelServer(context)
  const stopped = await laravelServer(context)
  let news = 'none'
  void stopped.server.whenEnded().then(() => (news = 'ended'))
  await died.server.start(context.signal)
  await stopped.server.start(context.signal)

  // Act
  const answer = await outcomeOf(died.server.answerOf('/die', context.signal))
  const end = await died.server.whenEnded()
  const releasedBefore = died.kept()
  await stopped.server.stop()

  // Assert
  assert.equal(
    answer,
    "LARAVEL_SERVER_FAILED server-exited: PHP's web server ended at the first request (exit code 255): PHP Fatal error: out of memory",
  )
  assert.deepEqual(end, {
    exitCode: 255,
    outputTail: 'PHP Fatal error: out of memory',
  })
  // The number of a process that is gone is not kept for a signal.
  assert.equal(releasedBefore, undefined)
  assert.equal(news, 'none')
})

// Value: protects=a server that ignores the first signal ends too, and a second stop while it ends is the same stop; fails_when=the port stays taken, or the folder goes while PHP still runs; no_claim=none
test('a server that ignores the first signal is killed', async (context) => {
  // Arrange
  const run = await laravelServer(context, { mode: 'stubborn' })
  await run.server.start(context.signal)
  const processId = run.kept()?.processId ?? 0

  // Act
  const ends = await Promise.all([run.server.stop(), run.server.stop()])

  // Assert
  assert.deepEqual(ends, [{}, {}])
  assert.equal(isProcessGone(processId), true)
  assert.deepEqual(runFolders(), [])
})

// Value: protects=Stop right after the start takes no five seconds, although PHP was starting a worker when it was asked to end; fails_when=that worker, which missed the signal, runs on until it is killed; no_claim=the moments in which PHP does so, which a check by hand measured
test('a worker that PHP was just starting ends with it at once', async (context) => {
  // Arrange
  const run = await laravelServer(context, { mode: 'forking' })
  await run.server.start(context.signal)
  const asked = performance.now()

  // Act
  const end = await run.server.stop()
  const tookMs = performance.now() - asked

  // Assert
  assert.deepEqual(end, {})
  assert.ok(tookMs < 4_000, `the stop took ${Math.round(tookMs)} ms`)
})

// Value: protects=a run without a PHP stop has no pause to continue and no stop to give up; fails_when=the page's run is told of a pause that cannot be; no_claim=none
test('a server without a debugger stands at no stop', async (context) => {
  // Arrange
  const { server } = await laravelServer(context)

  // Act
  server.retire(1)
  const passed = server.passedHits(1)
  const refusal = await outcomeOf(
    server.continuePause({ sessionId: 's', threadId: 1, generation: 1 }),
  )

  // Assert
  assert.deepEqual(passed, {})
  assert.equal(
    refusal,
    'STALE_PAUSE undefined: PHP runs without a debugger in this run, so it stands at no stop.',
  )
})
