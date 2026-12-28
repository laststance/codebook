import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { createPhpTestRunAsker } from '../utils/createPhpTestRunAsker'
import { rustBinCwdChangedError } from '../utils/verifyRustBinCwd'

import { CART_PROJECT } from './utils/phpCartProject'
import { phpTestRun, runFolders } from './utils/phpTestRunHarness'
import { acceptedPhp, standInPhp } from './utils/standInPhp'

type StandInPhp = Awaited<ReturnType<typeof standInPhp>>

// Value: protects=the learner agrees to exactly what starts: this PHP, this test, this folder; PHPUnit then gets that one test with its records and its cache outside of the project, and only the short list of variables; fails_when=another method runs, a variable of the agent reaches the test, or the history learns of another PHP than the dialog named; no_claim=the real debugger
test('the learner is asked about the test that then runs, once, with its records outside of the project', async (context) => {
  // Arrange
  const { run, questions, heard, server, reaches, php, project } =
    await phpTestRun(context, {
      onStart: async (started) => {
        await started.startPhp()
        started.pauseAtStop(0)
      },
    })

  // Act
  await run.prepare()
  const paused = await reaches('paused')
  const launched = server()!.launched()
  const cacheFolder = launched.args[4] ?? ''
  const isCacheThere = existsSync(cacheFolder)
  await run.continue(paused.pause!)
  server()!.settle({ kind: 'ended', exitCode: 0 })
  const ended = await reaches('ended')

  // Assert
  assert.deepEqual(questions, [
    {
      runId: 'php-run-1',
      phpVersion: '8.5.13',
      phpPath: '~/bin/php',
      xdebugVersion: '3.5.3',
      testClass: 'Shop\\Tests\\CartTest',
      testName: 'testTotal',
      testFile: 'tests/CartTest.php',
      packageRoot: '.',
    },
  ])
  assert.deepEqual(launched.args, [
    'vendor/bin/phpunit',
    '--colors=never',
    '--do-not-record-test-run-history',
    '--cache-directory',
    cacheFolder,
    '--no-coverage',
    '--no-logging',
    '--display-skipped',
    '--display-incomplete',
    '--filter',
    String.raw`/^Shop\\Tests\\CartTest::testTotal( with data set .*)?$/s`,
    'tests/CartTest.php',
  ])
  assert.match(cacheFolder, /\/codebook-php-\d+-\w+\/phpunit$/)
  assert.equal(isCacheThere, true)
  assert.equal(launched.cwd, project.folder)
  assert.deepEqual(launched.env, { PATH: php.path, HOME: php.folder })
  const facts = {
    phpVersion: '8.5.13',
    xdebugVersion: '3.5.3',
    phpunitVersion: '13.4.8',
    runner: 'phpunit',
    testClass: 'Shop\\Tests\\CartTest',
  }
  assert.deepEqual(heard.target, [facts])
  assert.deepEqual(paused.target, facts)
  assert.equal(paused.captures[0]?.dataSet, '"one tea"')
  assert.equal(server()!.target.shownName, 'CartTest::testTotal')
  assert.deepEqual(server()!.target.test, {
    testClass: 'Shop\\Tests\\CartTest',
    testName: 'testTotal',
  })
  assert.deepEqual(ended.stopsReached, [0])
  await waitUntil(
    () => !existsSync(dirname(cacheFolder)),
    'the run’s folder to go',
  )
})

// Value: protects=the values, the output, the errors and the history hide with one mask, and the debugger's token is in it; fails_when=the history or the terminal shows a secret of the project; no_claim=a value the program changed
test('one mask hides the project’s secrets in the output, the chat and the history', async (context) => {
  // Arrange
  const { run, heard, masks, server, reaches, fake } = await phpTestRun(
    context,
    {
      files: { '.env': 'DB_PASSWORD=hunter2-long\n' },
      onStart: async (started) => {
        await started.startPhp()
        started.event('output', {
          category: 'stdout',
          output: 'denied for hunter2-long\n',
        })
        started.settle({ kind: 'ended', exitCode: 1 })
      },
    },
  )

  // Act
  await run.prepare()
  const view = await reaches('ended')

  // Assert
  assert.deepEqual(view.outputTail, ['denied for [masked]'])
  assert.deepEqual(heard.output, ['denied for [masked]\n'])
  const { target } = server()!
  assert.equal(masks[0], target.mask)
  assert.equal(target.mask.hide(target.connectionToken), '[masked]')
  assert.match(target.connectionToken, /^[\da-f]{32}$/)
  assert.equal(
    JSON.stringify(fake.editorEvents).includes('hunter2-long'),
    false,
  )
})

// Value: protects=what changed while the dialog stood open counts: a new secret is hidden, a moved folder of compiled views is looked at, a PHPUnit that would now be another one is taken as it is, and one that would be installed is refused, as is a configuration that was cached; fails_when=the plan's old answers start the test; no_claim=a change after the start
test('the project’s settings are read once more after the learner agreed', async (context) => {
  // Arrange
  let component = ''
  const changed = await phpTestRun(context, {
    whileAsked: (at) => {
      writeFileSync(
        at('.env'),
        'VIEW_COMPILED_PATH=/tmp/late/views\nA_KEY=late-hunter2\n',
      )
      component = at('order.blade.php')
      writeFileSync(component, '<?php\nnew class {\n}\n?>\n<p></p>\n')
      writeFileSync(
        at('vendor/phpunit/phpunit/src/Runner/Version.php'),
        "<?php new VersionId('9.6.21', $path);",
      )
    },
    onStart: (started) => started.startPhp(),
  })
  const removed = await phpTestRun(context, {
    whileAsked: (at) => rmSync(at('vendor'), { recursive: true }),
  })
  const cached = await phpTestRun(context, {
    whileAsked: (at) => {
      mkdirSync(at('bootstrap/cache'), { recursive: true })
      writeFileSync(at('bootstrap/cache/config.php'), '<?php return [];')
    },
  })

  // Act
  await changed.run.prepare()
  const running = await changed.reaches('running')
  const refused = await removed.run.prepare().catch((error: unknown) => error)
  await cached.run.prepare().catch(() => undefined)

  // Assert
  assert.equal(cached.run.view().runFailure?.details?.reason, 'config-cached')
  assert.equal(cached.server(), undefined)
  assert.equal(changed.masks[0]?.hide('late-hunter2'), '[masked]')
  assert.equal(running.target?.phpunitVersion, '9.6.21')
  assert.equal(
    changed
      .server()
      ?.target.copies?.copiesOf(component, 2)
      .some(({ path }) => path.startsWith('/tmp/late/views/')),
    true,
  )
  assert.equal(
    changed.server()?.launched().args.includes('--cache-directory'),
    false,
  )
  assert.ok(refused instanceof StudyError)
  assert.equal(refused.details?.reason, 'dependencies-missing')
  assert.equal(removed.server(), undefined)
  assert.deepEqual(removed.heard.end, [
    {
      kind: 'failed',
      failure: {
        code: 'PHP_TEST_SOURCE_REFUSED',
        reason: 'dependencies-missing',
      },
      stopsReached: [],
      stopsNotReached: [0],
    },
  ])
})

// Value: protects=the learner agreed to one test's code; a file that was written since is not started, and the run leaves no folder; fails_when=other code runs under the old answer, or the private folder stays for as long as the window lives; no_claim=the files the test loads
test('a test file that changes while the learner is asked is not started', async (context) => {
  // Arrange
  const { run, reaches, startsOfTest } = await phpTestRun(context, {
    whileAsked: (at) =>
      writeFileSync(at('tests/CartTest.php'), '<?php // other code'),
    onStart: () => assert.fail('PHP was started'),
  })

  // Act
  const refused = await run.prepare().catch((error: unknown) => error)
  const failed = await reaches('failed')
  await waitUntil(() => run.view().cleanupConfirmed, 'the clean-up')

  // Assert
  assert.deepEqual(runFolders(), [])
  assert.ok(refused instanceof StudyError)
  assert.equal(refused.code, 'PHP_TEST_FAILED')
  assert.equal(failed.runFailure?.details?.reason, 'binary-changed')
  assert.equal(
    refused.message,
    'Codebook could not confirm that the test file is still the one it checked (it may have been written, or a link in its path turned, since then), so it did not let the test start. Start the run again.',
  )
  assert.deepEqual(startsOfTest(), [])
})

// Value: protects=the learner agreed to one PHP with one Xdebug, which the dialog named; fails_when=a version manager or a turned link leads `php` to another one while the dialog is open and that one runs the test, or a setting that the run was planned with is taken for unchanged; no_claim=a PHP that changes in the moment between this check and its start
test('a php that became another one while the learner was asked starts nothing', async (context) => {
  // Arrange
  const other = await standInPhp()
  context.after(() => other.dispose())
  const answersWith =
    (change: Record<string, unknown>) =>
    (php: StandInPhp): Promise<void> => {
      const { installation } = acceptedPhp(php.folder)
      return php.answers({
        installation: { ...installation, ...change },
        withExtension: {
          [php.at('extensions/xdebug.so')]: {
            ...installation,
            xdebugVersion: '3.4.7',
          },
        },
      })
    }
  const changes: Array<(php: StandInPhp) => Promise<void>> = [
    // The same `php` of a version manager starts another version.
    answersWith({ version: '8.3.30' }),
    answersWith({ version: '8.0.30' }),
    // A link is turned to another PHP of the same version.
    async (php): Promise<void> => {
      rmSync(php.php)
      symlinkSync(other.php, php.php)
    },
    // The learner's settings are read from another folder now.
    (php): Promise<void> =>
      php.answers({
        installation: {
          ...acceptedPhp(php.folder).installation,
          scanPath: '/etc/php/other',
        },
      }),
  ]

  // Act
  const refusals = []
  for (const change of changes) {
    const { run, reaches, php, startsOfTest } = await phpTestRun(context, {
      // PHP is asked about these settings too, by whichever PHP stands there.
      files: { 'phpunit.xml': '<phpunit/>' },
      whileAsked: (_at, _run, asked) => change(asked),
      onStart: () => assert.fail('PHP was started'),
    })
    const refused = await run.prepare().catch((error: unknown) => error)
    const failed = await reaches('failed')
    assert.ok(refused instanceof StudyError)
    refusals.push({
      code: refused.code,
      details: { ...failed.runFailure?.details },
      message: refused.message
        .replaceAll(php.folder, '~')
        .replaceAll(other.folder, '<other>'),
      starts: startsOfTest(),
    })
  }

  // Assert
  const refusal = (now: string) => ({
    code: 'PHP_TEST_FAILED',
    details: { reason: 'binary-changed', sideEffects: 'none' },
    message: `The \`php\` on PATH is no longer as it was when you agreed to PHP 8.5.13 with Xdebug 3.5.3 (~/bin/php). ${now} Codebook did not start the test. Start the run again.`,
    starts: [],
  })
  assert.deepEqual(refusals, [
    refusal('It is PHP 8.3.30 with Xdebug 3.4.7 (~/bin/php) now.'),
    refusal(
      'The `php` on PATH (~/bin/php) is PHP 8.0.30; a php-test run needs PHP 8.1 or later.',
    ),
    refusal('It is PHP 8.5.13 with Xdebug 3.5.3 (<other>/bin/php) now.'),
    refusal('Its files or its settings changed.'),
  ])
})

// Value: protects=a stop's values belong to the text the article cites: one that was written while the dialog stood open starts nothing, and one written later is told to the debugger; fails_when=the test runs and the article's old line stands beside another statement's values; no_claim=when PHP loads the file, which a real run shows
test('a stop’s file that changes while the learner is asked starts nothing, and one that changes later is known to have changed', async (context) => {
  // Arrange
  const other = CART_PROJECT['src/Cart.php'].replace('{\n', '{\n    // late\n')
  const early = await phpTestRun(context, {
    whileAsked: (at) => writeFileSync(at('src/Cart.php'), other),
    onStart: () => assert.fail('PHP was started'),
  })
  const later = await phpTestRun(context, {
    onStart: (started) => started.startPhp(),
  })

  // Act
  const refused = await early.run.prepare().catch((error: unknown) => error)
  await later.run.prepare()
  await later.reaches('running')
  const { hasChanged } = later.server()!.target
  const cart = later.project.at('src/Cart.php')
  const before = hasChanged(cart)
  writeFileSync(cart, other)
  const after = hasChanged(cart)
  rmSync(cart)

  // Assert
  assert.ok(refused instanceof StudyError)
  assert.equal(refused.code, 'SOURCE_CHANGED')
  assert.match(
    refused.message,
    /^Stop 0 source "src\/Cart\.php" has SHA-256 [\da-f]{64}, not declared [\da-f]{64}\.$/,
  )
  assert.equal(early.server(), undefined)
  assert.deepEqual(early.startsOfTest(), [])
  assert.deepEqual(
    [before, after, hasChanged(cart), hasChanged('/elsewhere/Cart.php')],
    [false, true, true, false],
  )
})

// Value: protects=Stop while the learner is still asked ends the run at once, and a late answer starts nothing; fails_when=the test runs after its run was stopped; no_claim=none
test('a run stopped while the learner is asked starts nothing', async (context) => {
  // Arrange
  const { run, reaches, masks, server } = await phpTestRun(context, {
    whileAsked: (_at, asked) => void asked.stop(),
  })

  // Act
  await run.prepare()
  const view = await reaches('stopped')

  // Assert
  assert.equal(view.stoppedBy, 'codebook')
  assert.deepEqual(masks, [])
  assert.equal(server(), undefined)
})

// Value: protects=a stop that the program runs over outside the chosen test is counted, in the view and in the history; fails_when=the learner reads "not reached" about a line that ran; no_claim=who counts it
test('stops that were run over outside the chosen test are counted', async (context) => {
  // Arrange
  const { run, heard, reaches } = await phpTestRun(context, {
    onStart: async (started) => {
      await started.startPhp()
      started.target.onPassed({ stopIndex: 0, count: 1 })
      started.target.onPassed({ stopIndex: 0, count: 3 })
      started.settle({ kind: 'ended', exitCode: 0 })
    },
  })

  // Act
  await run.prepare()
  const view = await reaches('ended')

  // Assert
  assert.deepEqual(view.stopsPassed, [{ stopIndex: 0, count: 3 }])
  assert.deepEqual(heard.end[0]?.stopsPassed, [{ stopIndex: 0, count: 3 }])
})

// Value: protects=a chat's stop is shown although the learner has a breakpoint on its very line: the first pause is the stop's, a later one is theirs, and their breakpoint stays; fails_when=the first pause counts as theirs and the chat gets no values, the run waits for the editor to take a breakpoint away that stays there, or the later pause is run over; no_claim=the real editor, whose rule of one breakpoint for a line the stand-in follows
test('the learner’s own breakpoint on the line of a stop leaves the stop to the chat, and pauses there from then on', async (context) => {
  // Arrange
  let markLine = (): void => undefined
  const { run, server, reaches, fake, project, heard } = await phpTestRun(
    context,
    {
      whileAsked: () => markLine(),
      onStart: async (started) => {
        await started.startPhp()
        started.pauseAtStop(0)
      },
    },
  )
  const cart = project.at('src/Cart.php')
  fake.keepOneBreakpointPerLine()
  markLine = (): void => fake.addLearnerBreakpoint(cart, 6)

  // Act
  await run.prepare()
  const first = await reaches('paused', 'learner-paused')
  assert.ok(first.pause, `it reads ${first.state}`)
  const continuedAt = performance.now()
  await run.continue(first.pause)
  const goesOnAfter = performance.now() - continuedAt
  server()!.pauseAtStop(0)
  const later = await reaches('learner-paused')
  server()!.settle({ kind: 'ended', exitCode: 0 })
  const ended = await reaches('ended')

  // Assert
  assert.equal(first.state, 'paused')
  assert.deepEqual(
    heard.stops.map(({ stopIndex, source }) => [stopIndex, source.line]),
    [[0, 6]],
  )
  // The editor is given 3 seconds to answer when a breakpoint is taken away.
  assert.ok(goesOnAfter < 2500, `PHP went on after ${goesOnAfter} ms`)
  assert.equal(later.pause, undefined)
  assert.deepEqual(ended.stopsReached, [0])
  assert.deepEqual(fake.linesShownIn(cart), [6])
  assert.equal(fake.breakpoints().length, 1)
})

// Value: protects=the same for a breakpoint that the learner sets during the run: the line of a later stop shows Codebook's already, so they click it away and back; fails_when=the stop is lost for the chat once the learner's stands in its place; no_claim=a line they leave without a breakpoint, where nothing pauses
test('a breakpoint the learner sets on a later stop’s line, while an earlier one is shown, leaves that stop to the chat', async (context) => {
  // Arrange
  const { run, server, reaches, fake, project } = await phpTestRun(context, {
    declares: {
      additionalStops: [
        {
          path: 'src/Cart.php',
          hash: sha256(CART_PROJECT['src/Cart.php']),
          line: 4,
          column: 1,
          anchorIndex: 0,
          inspections: [{ path: '$prices[0]', mode: 'value', required: true }],
        },
      ],
    },
    onStart: async (started) => {
      await started.startPhp()
      started.pauseAtStop(1)
    },
  })
  const cart = project.at('src/Cart.php')
  fake.keepOneBreakpointPerLine()
  await run.prepare()
  const earlier = await reaches('paused')

  // Act
  await fake.clickGutter(cart, 6)
  const linesBetween = fake.linesShownIn(cart)
  await fake.clickGutter(cart, 6)
  // The shown stop's own breakpoint goes, too: the editor has nothing left to take away there.
  await fake.clickGutter(cart, 4)
  const continuedAt = performance.now()
  await run.continue(earlier.pause!)
  const goesOnAfter = performance.now() - continuedAt
  server()!.pauseAtStop(0)
  await waitUntil(
    () =>
      run.view().captures.length > 1 || run.view().state === 'learner-paused',
    'the later pause',
  )
  const later = run.view()

  // Assert
  assert.deepEqual(linesBetween, [4])
  assert.ok(goesOnAfter < 2500, `PHP went on after ${goesOnAfter} ms`)
  assert.equal(later.state, 'paused')
  assert.deepEqual(
    later.captures.map(({ stopIndex }) => stopIndex),
    [1, 0],
  )
  assert.deepEqual(fake.linesShownIn(cart), [6])
})

// Value: protects=a learner whose switched-off breakpoint stands on the line of a stop is told before the test starts, instead of a test that runs through without its pause; fails_when=PHP starts, or the run blames the line, which PHP has checked, in place of the breakpoint; no_claim=the real editor, which keeps the first breakpoint of a line, switched off or not
test('a switched-off breakpoint of the learner’s on the line of a stop refuses the run before the test starts', async (context) => {
  // Arrange
  let markLine = (): void => undefined
  let hasStarted = false
  const { run, fake, project } = await phpTestRun(context, {
    whileAsked: () => markLine(),
    onStart: () => {
      hasStarted = true
    },
  })
  fake.keepOneBreakpointPerLine()
  markLine = (): void =>
    fake.addLearnerBreakpoint(project.at('src/Cart.php'), 6, false)

  // Act
  await run.prepare().catch(() => undefined)
  await waitUntil(() => run.view().state === 'failed', 'the refusal')
  const { runFailure } = run.view()

  // Assert
  assert.equal(hasStarted, false)
  assert.equal(runFailure?.details?.reason, 'breakpoint-unbound')
  assert.equal(
    runFailure?.message,
    "A declared stop did not bind before the test started: stop 0 (src/Cart.php:6) did not bind. The learner's own breakpoint on src/Cart.php:6 is switched off or has a condition, a hit count or a log message, and the editor keeps one breakpoint for a line. The test did not run. Ask the learner to take that breakpoint out, then start again.",
  )
})

// Value: protects=no expression of a chat or a learner runs in the program, and the declared pause stays Codebook's; fails_when=the Debug Console reaches PHP; no_claim=none
test('the Debug Console is told that it runs nothing', async (context) => {
  // Arrange
  const { run, fake, reaches, answersTo } = await phpTestRun(context, {
    onStart: async (started) => {
      await started.startPhp()
      started.pauseAtStop(0)
    },
  })
  await run.prepare()
  await reaches('paused')

  // Act
  fake.learnerRequest('evaluate', { expression: '$sum', context: 'repl' })
  await waitUntil(() => answersTo('evaluate').length > 0, 'the answer')

  // Assert
  const [answer] = answersTo('evaluate')
  assert.equal(answer?.success, false)
  assert.match(
    JSON.stringify(answer),
    /Codebook's PHP debugger runs no expression at a pause\. The Variables view lists what the program holds\./,
  )
  assert.equal(run.view().state, 'paused')
})

// Value: protects=the learner knows what the test may do and that a killed editor can leave it half done; fails_when=the dialog hides one of them or promises that the test comes to its end, or an answer after the run's end starts it; no_claim=the editor's dialog
test('the dialog names the test, the PHP and what the test may do, and a late answer only shows a notice', async () => {
  // Arrange
  const shown: unknown[][] = []
  const notices: string[] = []
  let answer: (label: string) => void = () => undefined
  const ask = createPhpTestRunAsker(
    (...words) => {
      shown.push(words)
      return new Promise((resolve) => (answer = resolve))
    },
    (shortRunId) => notices.push(shortRunId),
  )
  const question = {
    runId: '0123456789abcdef',
    phpVersion: '8.5.13',
    phpPath: '~/bin/php',
    xdebugVersion: '3.5.3',
    testClass: 'Shop\\Tests\\CartTest',
    testName: 'testTotal',
    testFile: 'apps/api/tests/CartTest.php',
    packageRoot: 'apps/api',
  }
  const ended = new AbortController()

  // Act
  const asked = ask(question, new AbortController().signal)
  answer('Run once')
  const agreed = await asked
  const late = ask(
    { ...question, testClass: undefined, testName: 'it adds two prices' },
    ended.signal,
  )
  ended.abort()
  const lateAnswer = await late
  answer('Run once')
  await waitUntil(() => notices.length > 0, 'the notice')

  // Assert
  assert.equal(agreed, true)
  assert.equal(lateAnswer, false)
  assert.deepEqual(notices, ['01234567'])
  assert.deepEqual(shown[0], [
    'Run the test testTotal once?',
    'Codebook will run the PHPUnit test Shop\\Tests\\CartTest::testTotal once, in apps/api, with PHP 8.5.13 (~/bin/php) and Xdebug 3.5.3, under its debugger, for run 01234567. All its data sets run. Codebook writes nothing into the project; the test does what it does: it may write logs, cache files, and rows of the database it is set up for. If the editor is closed by force, the test may run on, and can end in the middle. Run it only if that is safe here. If this question stays after Codebook gave up waiting, Cancel it: an answer to it starts nothing.',
    'Run once',
  ])
  assert.equal(shown[1]?.[0], 'Run the test "it adds two prices" once?')
  assert.match(
    String(shown[1]?.[1]),
    /^Codebook will run the Pest test "it adds two prices" of apps\/api\/tests\/CartTest\.php once, in apps\/api, /,
  )
})

// Value: protects=a folder that was replaced after the learner agreed is named in this run's own words; fails_when=a PHP learner reads about Cargo and a binary; no_claim=when the folder counts as replaced
test('a replaced working folder is told as a PHP test that did not start', () => {
  // Act
  const error = rustBinCwdChangedError('php-test')

  // Assert
  assert.equal(error.code, 'PHP_TEST_FAILED')
  assert.equal(
    error.message,
    'Working folder changed after it was approved, so Codebook did not start the test. Start a new run.',
  )
  assert.deepEqual(error.details, {
    reason: 'cwd-changed',
    sideEffects: 'none',
  })
})

// Value: protects=the run's settings lead PHP to the debugger's port and carry the learner's own folder first; fails_when=the debugger gets another folder than the one that is removed; no_claim=that PHP reads them
test('the debugger gets the settings of the run’s own folder', async (context) => {
  // Arrange
  let settings = ''
  let scanPath = ''
  const { run, reaches, server } = await phpTestRun(context, {
    onStart: async (started) => {
      scanPath = await started.target.writeSettings(52_012)
      settings = readFileSync(
        join(scanPath.split(':').at(-1) ?? '', 'codebook.ini'),
        'utf8',
      )
      started.settle({ kind: 'ended', exitCode: 0 })
    },
  })

  // Act
  await run.prepare()
  await reaches('ended')

  // Assert
  assert.equal(
    scanPath,
    `/etc/php/conf.d:${dirname(server()!.launched().args[4] ?? '')}`,
  )
  assert.match(settings, /xdebug\.client_port=52012\n/)
})
