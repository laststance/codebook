import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { PROGRAM_RUNNING_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'
import type { PhpRunOutcome } from '../phpDebugTypes'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { phpTestRun, runFolders } from './utils/phpTestRunHarness'

const NOT_REACHED = { stopsReached: [], stopsNotReached: [0] }

// Value: protects=PHPUnit's exit code is a result beside the expected one, whatever it is, and the history hears of one end; fails_when=a failing test or a fatal error of PHP reads as a failure of Codebook, or an end is told twice; no_claim=what each code means
test('a test that ends by itself is a result with its exit code, also when it failed', async (context) => {
  // Act
  const ends = await Promise.all(
    [0, 1, 2, 255].map(async (exitCode) => {
      const { heard, reaches, run } = await phpTestRun(context, {
        declares: { expectedExitCode: 1 },
        onStart: async (server) => {
          await server.startPhp()
          server.settle({ kind: 'ended', exitCode })
        },
      })
      await run.prepare()
      const view = await reaches('ended', 'failed', 'stopped')
      return [view.state, view.result, view.cleanupConfirmed, heard.end]
    }),
  )

  // Assert
  assert.deepEqual(
    ends,
    [0, 1, 2, 255].map((exitCode) => {
      const result = { exitCode, expectedExitCode: 1 }
      return [
        'ended',
        result,
        true,
        [{ kind: 'exited', result, ...NOT_REACHED }],
      ]
    }),
  )
  await waitUntil(() => runFolders().length === 0, 'the runs’ folders to go')
})

// Value: protects=an end that PHP did not tell its debugger says so, because a stop may have been run over unseen; fails_when=the replay calls such a stop "not reached" without a word; no_claim=why PHP ended
test('a test that was killed from outside ends with its code and says that its end was not seen', async (context) => {
  // Arrange
  const { heard, reaches, run } = await phpTestRun(context, {
    onStart: async (server) => {
      await server.startPhp()
      server.settle({ kind: 'ended', exitCode: 137, isEndUnseen: true })
    },
  })

  // Act
  await run.prepare()
  const view = await reaches('ended')

  // Assert
  const result = { exitCode: 137, expectedExitCode: 0 }
  assert.equal(view.isEndUnseen, true)
  assert.deepEqual(heard.end, [
    { kind: 'exited', result, ...NOT_REACHED, isEndUnseen: true },
  ])
})

// Value: protects=the history names who stopped a run; fails_when=a stop of the chat reads as the learner's, or the learner's as an exit of the test; no_claim=none
test('a run the learner stops in the debugger and one the chat stops are told apart', async (context) => {
  // Arrange
  const start = () =>
    phpTestRun(context, {
      onStart: async (server) => {
        await server.startPhp()
        server.pauseAtStop(0)
      },
    })
  const learners = await start()
  const chats = await start()
  for (const { run, reaches } of [learners, chats]) {
    await run.prepare()
    await reaches('paused')
  }

  // Act
  learners.fake.learnerRequest('terminate', { restart: false })
  await learners.reaches('stopped')
  await chats.run.stop()

  // Assert
  const stops = { stopsReached: [0], stopsNotReached: [] }
  assert.deepEqual(learners.heard.end, [
    { kind: 'stopped', stoppedBy: 'learner', ...stops },
  ])
  assert.deepEqual(chats.heard.end, [
    { kind: 'stopped', stoppedBy: 'codebook', ...stops },
  ])
  assert.equal(chats.run.view().state, 'stopped')
  assert.equal(chats.run.view().cleanupConfirmed, true)
  assert.equal(chats.run.view().result, undefined)
})

// Value: protects=a PHP whose Xdebug never connects is a failure that says the test may have run, with PHP's own first lines and no secret in them; fails_when=the run reads as "nothing ran", or a password of PHP's error message is shown; no_claim=why the connection failed
test('a PHP that never reaches the debugger fails the run and is quoted without its secrets', async (context) => {
  // Arrange
  const { heard, reaches, run } = await phpTestRun(context, {
    files: { '.env': 'DB_PASSWORD=hunter2-long' },
    onStart: (server) =>
      server.settle({
        kind: 'no-contact',
        firstLines: 'PHP Warning: denied for hunter2-long\nin line 2\n',
      }),
  })

  // Act
  const refused = await run.prepare().catch((error: unknown) => error)
  const view = await reaches('failed')

  // Assert
  const sentence =
    'PHP started, but its Xdebug did not reach Codebook over 127.0.0.1 within 10 seconds, so the test was not paused; it may have run. A security tool may block connections inside this machine. PHP wrote: PHP Warning: denied for [masked]\nin line 2'
  assert.equal(view.runFailure?.message, sentence)
  assert.deepEqual(view.runFailure?.details, {
    reason: 'debugger-not-reached',
    sideEffects: 'unknown',
  })
  assert.ok(refused instanceof StudyError ? refused.message === sentence : true)
  assert.deepEqual(heard.end, [
    {
      kind: 'failed',
      failure: { code: 'PHP_TEST_FAILED', reason: 'debugger-not-reached' },
      ...NOT_REACHED,
    },
  ])
})

// Value: protects=a chat tells the learner whether the test can have run: not at all when PHP was never started, perhaps when PHP ended before its debugger; fails_when=a PHP that an update took away while the dialog stood open reads as "it may have run", or one that ended at once as a wait of 10 seconds; no_claim=how the debugger tells the two apart
test('a PHP that was never started and one that ended before its debugger are told apart', async (context) => {
  // Arrange
  const after = async (outcome: PhpRunOutcome) => {
    const { heard, reaches, run } = await phpTestRun(context, {
      files: { '.env': 'DB_PASSWORD=hunter2-long' },
      onStart: (server) => server.settle(outcome),
    })
    await run.prepare().catch(() => undefined)
    const { runFailure } = await reaches('failed')
    return [runFailure?.message, runFailure?.details, heard.end]
  }

  // Act
  const failures = [
    await after({
      kind: 'not-started',
      reason: 'spawn /opt/hunter2-long/php ENOENT',
    }),
    await after({ kind: 'no-contact', firstLines: '', exitCode: 255 }),
  ]

  // Assert
  assert.deepEqual(failures, [
    [
      'Codebook could not start PHP: spawn /opt/[masked]/php ENOENT. Nothing of the test ran. When PHP was updated or removed since Codebook checked it, start the run again.',
      { reason: 'launch-failed', sideEffects: 'none' },
      [
        {
          kind: 'failed',
          failure: { code: 'PHP_TEST_FAILED', reason: 'launch-failed' },
          ...NOT_REACHED,
        },
      ],
    ],
    [
      'PHP ended with exit code 255 before its Xdebug reached Codebook over 127.0.0.1, so the test was not paused; it may have run. A security tool may block connections inside this machine. PHP wrote nothing.',
      { reason: 'debugger-not-reached', sideEffects: 'unknown' },
      [
        {
          kind: 'failed',
          failure: { code: 'PHP_TEST_FAILED', reason: 'debugger-not-reached' },
          ...NOT_REACHED,
        },
      ],
    ],
  ])
  await waitUntil(() => runFolders().length === 0, 'the runs’ folders to go')
})

// Value: protects=a run whose connection breaks is told as failed once and keeps the stop it had recorded; fails_when=it reads as an ordinary exit because PHP ends a moment later, or what was recorded is lost; no_claim=how the debugger notices
test('a connection that breaks fails the run and keeps what was recorded', async (context) => {
  // Arrange
  const { heard, reaches, run, server } = await phpTestRun(context, {
    onStart: async (started) => {
      await started.startPhp()
      started.pauseAtStop(0)
    },
  })
  await run.prepare()
  await reaches('paused')

  // Act
  server()?.settle({ kind: 'connection-lost' })
  const view = await reaches('failed')
  server()?.target.onOutcome({ kind: 'ended', exitCode: 0 })

  // Assert
  assert.equal(
    view.runFailure?.message,
    "The connection to PHP's Xdebug broke while the test ran, so Codebook ended it. What was recorded until then is kept.",
  )
  assert.equal(heard.stops.length, 1)
  assert.deepEqual(heard.end, [
    {
      kind: 'failed',
      failure: { code: 'PHP_TEST_FAILED', reason: 'connection-lost' },
      stopsReached: [0],
      stopsNotReached: [],
    },
  ])
  assert.equal(run.view().state, 'failed')
})

// Value: protects=a time limit and PHP's exit at one moment give one end; fails_when=the history holds two ends, or the state changes after the first; no_claim=how long a real test may take
test('a test that runs into its time limit fails once, also when it ends in the same moment', async (context) => {
  // Arrange
  let expire: (() => void) | undefined
  const { heard, reaches, run } = await phpTestRun(context, {
    runClock: {
      now: () => performance.now(),
      set: (callback, delayMs) => {
        if (delayMs > 250_000 && delayMs <= PROGRAM_RUNNING_TIMEOUT_MS)
          expire = callback
        return () => undefined
      },
    },
    onStart: async (server) => {
      await server.startPhp()
    },
  })
  await run.prepare()
  await reaches('running')

  // Act
  expire?.()
  const view = await reaches('failed')
  await waitUntil(() => run.view().cleanupConfirmed, 'the test to be ended')

  // Assert
  assert.equal(
    view.runFailure?.message,
    'The PHP test ran for 300 seconds in all, outside its pauses, without ending.',
  )
  assert.deepEqual(heard.end, [
    {
      kind: 'failed',
      failure: { code: 'PHP_TEST_FAILED', reason: 'run-timeout' },
      ...NOT_REACHED,
    },
  ])
  assert.equal(run.view().state, 'failed')
  assert.equal(run.view().stoppedBy, undefined)
})

// Value: protects=a program that outlives the test is named with what to do, and the run's folder stays for the next run to judge; fails_when=the run claims that everything is gone; no_claim=what that program does
test('a program of the test that outlives it is named, after an exit and after a failure', async (context) => {
  // Arrange
  const after = async (
    outcome: { kind: 'ended'; exitCode: 0 } | { kind: 'connection-lost' },
  ) => {
    const harness = await phpTestRun(context, {
      onStart: async (server) => {
        await server.startPhp()
        server.settle({ ...outcome, leftGroup: 4711 })
      },
    })
    await harness.run.prepare().catch(() => undefined)
    await harness.reaches('ended', 'failed')
    await waitUntil(
      () => harness.run.view().cleanupConfirmed !== undefined,
      'the clean-up to be judged',
    )
    return harness.run.view()
  }

  // Act
  const views = [
    await after({ kind: 'ended', exitCode: 0 }),
    await after({ kind: 'connection-lost' }),
  ]

  // Assert
  const left =
    'a program the test started is still running in process group 4711, although Codebook sent it SIGTERM and SIGKILL: list it with "pgrep -l -g 4711" in a terminal, and end it there or restart the computer'
  assert.deepEqual(
    views.map((view) => [
      view.state,
      view.cleanupConfirmed,
      view.cleanupUnconfirmable,
    ]),
    [
      ['ended', false, [left]],
      ['failed', false, [left]],
    ],
  )
  const kept = runFolders()
  for (const name of kept)
    rmSync(join(tmpdir(), name), { recursive: true, force: true })
  assert.equal(kept.length, 2)
})

// Value: protects=nothing of the project runs and no history begins unless the learner says yes; fails_when=PHP starts the test after a Cancel, a late answer or a refusal of the plan; no_claim=the dialog's looks
test('a run that the learner declines or does not answer, or that is refused, starts nothing and leaves no history', async (context) => {
  // Arrange
  const declined = await phpTestRun(context, { confirms: false })
  const refused = await phpTestRun(context, {
    declares: { testName: 'testNothing' },
  })
  const late = await phpTestRun(context, {
    whileAsked: () => new Promise(() => undefined),
    runClock: {
      now: () => performance.now(),
      set: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs > 100_000 ? 10 : delayMs)
        return (): void => clearTimeout(timer)
      },
    },
  })

  // Act
  const errors = await Promise.all(
    [declined, late, refused].map(({ run }) =>
      run.prepare().catch((error: unknown) => error),
    ),
  )

  // Assert
  assert.deepEqual(
    errors.map(
      (error) =>
        error instanceof StudyError && [
          error.code,
          error.message,
          error.details?.sideEffects,
        ],
    ),
    [
      [
        'PHP_TEST_NOT_CONFIRMED',
        'The learner declined running the PHP test, so nothing was run.',
        'none',
      ],
      [
        'PHP_TEST_NOT_CONFIRMED',
        'The learner did not answer the PHP test confirmation dialog in time, so nothing was run.',
        'none',
      ],
      [
        'PHP_TEST_SOURCE_REFUSED',
        'Shop\\Tests\\CartTest has no method "testNothing". Its methods are testTotal. Nothing of the project was run.',
        'none',
      ],
    ],
  )
  for (const { run, masks, heard, server, startsOfTest } of [
    declined,
    late,
    refused,
  ]) {
    assert.equal(run.view().state, 'failed')
    assert.deepEqual(masks, [])
    assert.deepEqual(heard.end, [])
    assert.equal(server(), undefined)
    assert.deepEqual(startsOfTest(), [])
  }
})
