import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { LaravelPlan } from '../laravelRunTypes'
import { confirmLaravelRun } from '../utils/confirmLaravelRun'
import { createLaravelRunAsker } from '../utils/createLaravelRunAsker'
import type { RunClock } from '../utils/runningTimeLimit'

const INSTALLATION = {
  php: '/Users/ada/bin/php',
  binary: { path: '/opt/php/bin/php', identity: undefined },
  version: '8.5.13',
  xdebug: { file: '/opt/php/xdebug.so', isLoaded: false, version: '3.5.3' },
  scanPath: '',
  readingSettings: {},
}
const STOP: LaravelPlan['stops'][number] = {
  index: 1,
  declaredPath: 'app/A.php',
  citedPath: 'app/A.php',
  realPath: '/Users/ada/shop/app/A.php',
  hash: 'a'.repeat(64),
  line: 6,
  column: 1,
  inspections: [],
}
const PLAN: LaravelPlan = {
  workspace: '/Users/ada/shop',
  packageRoot: '/Users/ada/shop',
  packageRootRelative: '.',
  laravelVersion: '13.41.0',
  serverScript: '/Users/ada/shop/server.php',
  php: INSTALLATION,
  stops: [STOP],
  scripts: { from: 'dev-server', publicStopFiles: [] },
  compiledViews: [],
  hotFile: { kind: 'absent' },
  notes: [],
}

/** Asks about a plan and answers with the button or without; the question's words and the outcome come back. */
async function asked(
  options: {
    plan?: LaravelPlan
    environment?: Record<string, string>
    /** What the learner chose; `undefined` closes the dialog, and `never` leaves it open. */
    choice?: string | undefined | 'never'
    /** Runs when the time is over. */
    isTooLate?: boolean
    signal?: AbortSignal
  } = {},
) {
  const shown: string[][] = []
  const notices: string[] = []
  let answerLate = (_choice: string | undefined): void => undefined
  const ask = createLaravelRunAsker(
    (...words) => {
      shown.push(words)
      return options.choice === 'never'
        ? new Promise((resolve) => (answerLate = resolve))
        : Promise.resolve(options.choice)
    },
    (shortRunId) => notices.push(shortRunId),
  )
  const runClock: RunClock = {
    now: () => 0,
    set: (callback) => {
      if (options.isTooLate) setImmediate(callback)
      return () => undefined
    },
  }
  const outcome = await confirmLaravelRun({
    runId: '0123456789abcdef',
    plan: options.plan ?? PLAN,
    environment: options.environment ?? {},
    ask,
    hide: (text) => text.replaceAll('/Users/ada', '~'),
    signal: options.signal ?? new AbortController().signal,
    timeoutMs: 1_000,
    runClock,
  }).then(
    () => 'agreed',
    (error: unknown) =>
      error instanceof StudyError
        ? `${error.code} ${String(error.details?.reason)} ${String(error.details?.sideEffects)}: ${error.message}`
        : String(error),
  )
  return { shown, notices, outcome, answerLate }
}

// Value: protects=the learner decides knowing that the application runs against the database of its .env file, with which PHP, and where it pauses; fails_when=the question leaves out the database, a private folder is shown, or a page speaks of an Xdebug or a Vite that its run does not use; no_claim=what the learner makes of it
test('the question names the application, the PHP, the pauses and that nothing is undone', async () => {
  // Act
  const debugged = await asked({
    choice: 'Start',
    environment: { QUEUE_CONNECTION: 'sync', APP_LOCALE: 'ja' },
  })
  const two = await asked({
    choice: 'Start',
    plan: { ...PLAN, stops: [STOP, { ...STOP, index: 2 }] },
  })
  const plain = await asked({
    choice: 'Start',
    plan: {
      ...PLAN,
      packageRoot: '/Users/ada/shops/apps/web',
      packageRootRelative: 'apps/web',
      php: { php: '/usr/bin/php', version: '8.4.2' },
      stops: [],
      scripts: { from: 'public', publicStopFiles: [] },
    },
  })

  // Assert
  assert.equal(debugged.outcome, 'agreed')
  assert.deepEqual(debugged.shown, [
    [
      'Start shop for this page run?',
      "Codebook will start this Laravel 13.41.0 application (folder .) with PHP 8.5.13 (~/bin/php) on 127.0.0.1, its Vite dev server beside it, and open its page in Codebook's own browser, for run 01234567. PHP pauses at 1 line, under Xdebug 3.5.3. The application uses the database and the services of its .env file, and what the page does there is real: Codebook does not undo it. Codebook writes nothing into the project; Laravel and Vite do what they do on each start: logs and views in storage/, public/hot while Vite runs, and what the project's own Vite plugins generate. It adds for PHP: QUEUE_CONNECTION=sync, APP_LOCALE=ja. If this question stays after Codebook gave up waiting, Cancel it: an answer to it starts nothing.",
      'Start',
    ],
  ])
  assert.match(two.shown[0]?.[1] ?? '', / PHP pauses at 2 lines, under /)
  assert.equal(plain.shown[0]?.[0], 'Start web for this page run?')
  assert.match(
    plain.shown[0]?.[1] ?? '',
    /application \(folder apps\/web\) with PHP 8\.4\.2 \(\/usr\/bin\/php\)/,
  )
  assert.match(
    plain.shown[0]?.[1] ?? '',
    / on 127\.0\.0\.1 and open its page .* Laravel does what it does on each start: logs and views in storage\/\. If this/,
  )
  assert.doesNotMatch(
    plain.shown[0]?.[1] ?? '',
    /Xdebug|It adds|Vite|public\/hot/,
  )
})

// Value: protects=nothing of the project runs without the learner's yes, also when the yes comes after the run gave up; fails_when=a closed dialog or a late Start counts, or the late one says nothing; no_claim=none
test('without the learner’s Start nothing runs, and a late one is told that the run is over', async () => {
  // Act
  const declined = await asked({ choice: undefined })
  const late = await asked({ choice: 'never', isTooLate: true })
  late.answerLate('Start')
  await new Promise((resolve) => setImmediate(resolve))
  const stopped = await asked({
    choice: 'Start',
    signal: AbortSignal.abort(new Error('The run was stopped.')),
  })

  // Assert
  assert.equal(
    declined.outcome,
    'LARAVEL_NOT_CONFIRMED declined none: The learner declined starting the Laravel application, so nothing was run.',
  )
  assert.equal(
    late.outcome,
    'LARAVEL_NOT_CONFIRMED timeout none: The learner did not answer the question about starting the Laravel application in time, so nothing was run.',
  )
  assert.deepEqual(late.notices, ['01234567'])
  assert.equal(stopped.outcome, 'Error: The run was stopped.')
  assert.deepEqual(stopped.shown, [])
})
