import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGone } from '../utils/isProcessGone'

import {
  laravelServer,
  PAGE_REQUEST,
  PAGE_STAMP,
} from './utils/laravelServerHarness'
import { runFolders } from './utils/phpTestRunHarness'

/** The outcome of a promise: its value, or its error as code, reason and sentence. */
const outcomeOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.catch((error: unknown) =>
    error instanceof StudyError
      ? `${error.code} ${String(error.details?.reason)}: ${error.message}`
      : String(error),
  )

// Value: protects=PHP's server runs in a debug session of the editor for as long as the page needs it, although the debugger was written for programs that end by themselves; fails_when=the session is taken for one of the page's own, the launch waits for an end, or the run goes on with an Xdebug that reached nobody; no_claim=the real editor and the real debugger
test('PHP is served in a debug session, and the entry page proves that Xdebug reaches Codebook', async (context) => {
  // Arrange
  const run = await laravelServer(context, { isDebugged: true })
  const { server, port, project } = run

  // Act
  await server.start(context.signal)
  const answer = await server.answerOf('/', context.signal)
  const [folder = ''] = runFolders()
  const settings = readFileSync(join(tmpdir(), folder, 'codebook.ini'), 'utf8')
  const launch = run
    .standIn()
    .requests.find(({ command }) => command === 'launch')?.arguments as {
    args: string[]
    cwd: string
    env: Record<string, string>
  }

  // Assert
  assert.deepEqual(answer, { status: 200 })
  assert.deepEqual(launch.args, [
    '-S',
    `127.0.0.1:${port}`,
    project.at(
      'vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php',
    ),
  ])
  assert.equal(launch.cwd, project.at('public'))
  assert.equal(launch.env.APP_URL, `http://localhost:${port}`)
  assert.equal(launch.env.PHP_CLI_SERVER_WORKERS, '4')
  assert.equal(launch.env.XDEBUG_MODE, undefined)
  // With OPcache on, the first request of a file would run over its stop.
  assert.match(settings, /^xdebug\.client_port=52011$/m)
  assert.match(settings, /^opcache\.enable=0$/m)
  assert.deepEqual(run.heard, ['written down, then named to the launcher'])
  assert.deepEqual(
    run.editor
      .breakpoints()
      .map(({ location }) => [
        location.uri.fsPath,
        location.range.start.line + 1,
      ]),
    [[project.at('app/OrderController.php'), 6]],
  )
})

// Value: protects=the learner is told of a security tool that blocks connections instead of waiting for a pause that never comes, also when their page refuses a guest and only the browser's own load decides; fails_when=an answer alone counts as proof, or a refusal hides that no stop could pause; no_claim=which tool it is
test('an application that answers while its Xdebug reaches nobody ends the start', async (context) => {
  // Arrange
  const { server } = await laravelServer(context, {
    isDebugged: true,
    isReached: false,
  })
  await server.start(context.signal)

  // Act
  const answered = await outcomeOf(server.answerOf('/', context.signal))
  const refused = await outcomeOf(server.answerOf('/quiet', context.signal))

  // Assert
  const notReached =
    'LARAVEL_SERVER_FAILED debugger-not-reached: Laravel answered, but its Xdebug did not reach Codebook over 127.0.0.1, so no PHP stop could pause. A security tool may block connections inside this machine.'
  assert.equal(answered, notReached)
  assert.equal(refused, notReached)
})

// Value: protects=the page's run gets the pause with the request it belongs to and what PHP held there, and lets it go on itself; fails_when=the readiness request pauses or counts as an earlier request of the page, the pause names no request, its own continuation reads as a move of the learner, or the request is answered while it stands; no_claim=whose request a hit is, which the page's run says
test('a request of the page pauses at the stop, tells its request, and is answered once the run continues it', async (context) => {
  // Arrange
  const run = await laravelServer(context, { isDebugged: true })
  const { server, heard, pauses } = run
  await server.start(context.signal)
  await server.answerOf('/stop', context.signal)
  let answered = false

  // Act
  const request = run.request('/stop').then(({ status }) => {
    answered = true
    return status
  })
  await waitUntil(() => pauses.length > 0, 'the pause', 10_000)
  const [pause] = pauses
  assert.ok(pause)
  const answeredAtPause = answered
  await server.continuePause(pause.identity)
  const status = await request

  // Assert
  // The readiness request ran the line, too, and is no request of the page.
  assert.deepEqual(run.standIn().verdicts, [
    { action: 'pause', request: PAGE_REQUEST },
  ])
  assert.equal(pause.stopIndex, 1)
  assert.equal(pause.stamp, PAGE_STAMP)
  assert.equal(pause.request, PAGE_REQUEST)
  assert.equal(pause.capture.source.path, 'app/OrderController.php')
  assert.equal(pause.capture.source.line, 6)
  // The article's own text of the file reached the reader of values.
  assert.deepEqual(pause.capture.facts, [
    {
      path: 'title',
      mode: 'value',
      display: 'return $title;',
      type: 'string',
    },
  ])
  assert.equal(answeredAtPause, false)
  assert.equal(status, 200)
  assert.deepEqual(heard, ['written down, then named to the launcher', 'pause'])
})

// Value: protects=the learner's own breakpoint on the very line of a stop costs them neither the run nor a wait: PHP shows the stop, and goes on when the run lets it; fails_when=the pause counts as the learner's, which ends a page's run, or the run waits for the editor to take a breakpoint away that stays there; no_claim=a breakpoint of theirs on another line, which PHP never gets
test('the learner’s own breakpoint on the line of a stop leaves the stop to the run', async (context) => {
  // Arrange
  const run = await laravelServer(context, { isDebugged: true })
  const { server, heard, pauses } = run
  const stopFile = run.project.at('app/OrderController.php')
  run.editor.keepOneBreakpointPerLine()
  run.editor.addLearnerBreakpoint(stopFile, 6)
  await server.start(context.signal)
  const answer = run.request('/stop').then(({ status }) => status)

  // Act
  await waitUntil(() => pauses.length > 0, 'the pause', 10_000)
  const [pause] = pauses
  assert.ok(pause)
  const continuedAt = performance.now()
  await server.continuePause(pause.identity)
  const goesOnAfter = performance.now() - continuedAt

  // Assert
  assert.equal(pause.stopIndex, 1)
  assert.equal(await answer, 200)
  assert.deepEqual(heard, ['written down, then named to the launcher', 'pause'])
  // The editor is given 3 seconds to answer when a breakpoint is taken away.
  assert.ok(goesOnAfter < 2500, `PHP went on after ${goesOnAfter} ms`)
  assert.deepEqual(
    run.editor
      .breakpoints()
      .map(({ location }) => [
        location.uri.fsPath,
        location.range.start.line + 1,
      ]),
    [[stopFile, 6]],
  )
})

// Value: protects=the page's run stops waiting for the values of a request that ended at its stop; fails_when=the debugger's word stays between the two; no_claim=when the debugger says so (phpRequestDebugServer.test.ts)
test('a request that ended at its stop is told to the page’s run', async (context) => {
  // Arrange
  const run = await laravelServer(context, { isDebugged: true })
  await run.server.start(context.signal)

  // Act
  run.standIn().dropHit('codebook-request-of-the-page')

  // Assert
  assert.equal(
    run.heard.at(-1),
    'hit 1 of codebook-request-of-the-page dropped',
  )
})

// Value: protects=a learner whose breakpoint on the line of a stop is switched off or has a condition is told of it by its place before PHP serves, instead of waiting for a pause that cannot come; fails_when=the server starts, or the failure blames the line, which PHP has checked; no_claim=the real editor, which keeps the first breakpoint of a line, whatever it is
for (const [what, enabled, condition] of [
  ['switched-off', false, undefined],
  ['conditional', true, '$title === ""'],
] as const)
  test(`a ${what} breakpoint of the learner’s on the line of a stop ends the start before PHP runs`, async (context) => {
    // Arrange
    const run = await laravelServer(context, { isDebugged: true })
    run.editor.keepOneBreakpointPerLine()
    run.editor.addLearnerBreakpoint(
      run.project.at('app/OrderController.php'),
      6,
      enabled,
      condition,
    )

    // Act
    const started = await outcomeOf(run.server.start(context.signal))
    await run.server.stop()

    // Assert
    assert.equal(
      started,
      "LARAVEL_SERVER_FAILED breakpoint-unbound: A declared stop did not bind before the server started: stop 1 (app/OrderController.php:6) did not bind. The learner's own breakpoint on app/OrderController.php:6 is switched off or has a condition, a hit count or a log message, and the editor keeps one breakpoint for a line. The server did not run. Ask the learner to take that breakpoint out, then start again.",
    )
    assert.equal(run.kept(), undefined)
    assert.deepEqual(run.heard, [])
    assert.deepEqual(runFolders(), [])
  })

// Value: protects=the run ends as every page run does when the learner moves PHP by the editor's own buttons, instead of showing a pause that is over; fails_when=their continue or their Stop is taken for the run's own; no_claim=a step, which comes as another pause of theirs
test('the learner’s own continue, and their Stop, are told as theirs', async (context) => {
  // Arrange
  const continued = await laravelServer(context, { isDebugged: true })
  const stopped = await laravelServer(context, { isDebugged: true })
  for (const { server } of [continued, stopped])
    await server.start(context.signal)
  const request = continued.request('/stop')
  await waitUntil(() => continued.pauses.length > 0, 'the pause', 10_000)

  // Act
  continued.editor.learnerRequest('continue', { threadId: 1 })
  await request
  stopped.editor.learnerRequest('terminate')
  await waitUntil(
    () => stopped.heard.includes('foreign move'),
    'the learner’s Stop',
    10_000,
  )

  // Assert
  assert.deepEqual(continued.heard, [
    'written down, then named to the launcher',
    'pause',
    'foreign move',
  ])
  assert.deepEqual(stopped.heard, [
    'written down, then named to the launcher',
    'foreign move',
    'release',
  ])
})

// Value: protects=what a stop at a pause leaves: no PHP that goes on with the learner's request, no port, no folder; fails_when=the request is let go before PHP is ended, or the run hears of its own stop as news; no_claim=the order of the real sockets, which the debugger's own tests have
test('a stop at a pause ends PHP while the request still stands', async (context) => {
  // Arrange
  const run = await laravelServer(context, { isDebugged: true })
  const { server, heard } = run
  let news = 'none'
  void server.whenEnded().then(() => (news = 'ended'))
  await server.start(context.signal)
  const processId = run.kept()?.processId ?? 0
  const request = outcomeOf(run.request('/stop').then(() => 'answered'))
  await waitUntil(() => run.pauses.length > 0, 'the pause', 10_000)

  // Act
  const end = await server.stop()

  // Assert
  assert.deepEqual(end, {})
  assert.notEqual(await request, 'answered')
  assert.equal(isProcessGone(processId), true)
  assert.deepEqual(runFolders(), [])
  assert.equal(news, 'none')
  assert.deepEqual(heard, [
    'written down, then named to the launcher',
    'pause',
    'release',
  ])
})

// Value: protects=the run is told why it cannot go on when PHP dies, or its debugger is lost at a pause; fails_when=one of them passes unseen, or an ordinary end reads as a lost connection; no_claim=when the debugger calls a connection lost
test('PHP that dies, and a connection that breaks at a pause, are told apart', async (context) => {
  // Arrange
  const died = await laravelServer(context, { isDebugged: true })
  const lost = await laravelServer(context, { isDebugged: true })
  for (const { server } of [died, lost]) await server.start(context.signal)

  // Act
  const request = outcomeOf(died.request('/die'))
  const end = await died.server.whenEnded()
  await request
  lost.standIn().loseConnection()
  const failure = await outcomeOf(lost.server.whenEnded())

  // Assert
  assert.deepEqual(end, {
    exitCode: 255,
    outputTail: 'PHP Fatal error: out of memory',
  })
  assert.equal(
    failure,
    "LARAVEL_SERVER_FAILED connection-lost: The connection to PHP's Xdebug broke while a request stood at a stop, so Codebook ended the run. What was recorded until then is kept.",
  )
})

// Value: protects=a server that never came up is told with PHP's own sentence and leaves no session open; fails_when=the start waits for its whole time or reports a debugger; no_claim=none
test('a server under the debugger that finds its port taken ends the start with what PHP says', async (context) => {
  // Arrange
  const run = await laravelServer(context, { isDebugged: true, mode: 'busy' })

  // Act
  const started = await outcomeOf(run.server.start(context.signal))
  const end = await run.server.stop()

  // Assert
  assert.match(
    String(started),
    /^LARAVEL_SERVER_FAILED server-not-started: PHP's web server did not start on 127\.0\.0\.1:\d+: .*Failed to listen on /,
  )
  assert.deepEqual(end, {})
  assert.deepEqual(runFolders(), [])
})

// Value: protects=a PHP that the system does not start is told with the system's own sentence and leaves nothing open; fails_when=the start waits for its whole time, or says that PHP wrote nothing; no_claim=which systems refuse
test('a PHP that the system does not start ends the start with the system’s sentence', async (context) => {
  // Arrange
  const run = await laravelServer(context, {
    isDebugged: true,
    whyNotStarted: 'spawn php EACCES',
  })

  // Act
  const started = await outcomeOf(run.server.start(context.signal))
  const end = await run.server.stop()

  // Assert
  assert.match(
    String(started),
    /^LARAVEL_SERVER_FAILED server-not-started: PHP's web server did not start on 127\.0\.0\.1:\d+: spawn php EACCES$/,
  )
  assert.deepEqual(end, {})
  assert.deepEqual(runFolders(), [])
})

// Value: protects=the page's run gives up a stop at the debugger, reads why hits of it ran on, and the cookies of a request are hidden from then on and told to the run, which can have recorded one before; fails_when=one of the three gets lost between the run and the debugger; no_claim=what the debugger does with them
test('the run and the debugger hear each other about stops, stamps and secrets', async (context) => {
  // Arrange
  const run = await laravelServer(context, { isDebugged: true })
  const { server } = run
  const before = server.passedHits(1)
  await server.start(context.signal)
  const { target } = run.standIn()
  const session = 'c'.repeat(40)

  // Act
  server.retire(1)
  target.onSecrets([session])

  // Assert
  assert.deepEqual(before, {})
  assert.deepEqual(run.standIn().retired, [1])
  assert.deepEqual(server.passedHits(1), { 'before-operation': 2 })
  assert.equal(target.isOfPage(PAGE_STAMP), true)
  assert.equal(target.isOfPage('codebook-request-of-nobody'), false)
  assert.equal(target.mask.hide(`cookie ${session}`), 'cookie [masked]')
  assert.equal(run.heard.at(-1), `secrets ${session}`)
})
