import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { runUnderXdebug } from './utils/phpUnderXdebug'
import { REAL_PHPS } from './utils/realPhp'

for (const { label, skip, real } of REAL_PHPS) {
  // Value: protects=a real test pauses at each pass over the stop, with its values, in a folder with odd characters, and ends with its own output and code; fails_when=a pause is missing, one of the data provider counts, or the output changes; no_claim=PHPUnit itself (the run's native row).
  test(
    `${label}: a test pauses at a stop and ends as without a debugger`,
    {
      skip,
    },
    async (context) => {
      // Act
      const run = await runUnderXdebug(context, { real, method: 'testTotal' })

      // Assert
      assert.deepEqual(run.pauses, [
        'runner total.php:10 0',
        'runner total.php:10 3',
      ])
      assert.deepEqual(run.passed, [
        { stopIndex: 0, count: 1 },
        { stopIndex: 0, count: 2 },
      ])
      assert.equal(run.stdout, 'total 7\n')
      assert.deepEqual(run.outcome, { kind: 'ended', exitCode: 0 })
    },
  )

  // Value: protects=many values that are opened at once are all read, however long the questions are together; fails_when=Xdebug closes the connection, which it does above 64 KB of waiting questions; no_claim=what the real reader asks.
  test(
    `${label}: a dozen long questions at once are all answered`,
    {
      skip,
    },
    async (context) => {
      // Arrange
      const texts = Array.from('abcdefghijkl', (letter) =>
        letter.repeat(20_000),
      )
      const answers: string[] = []

      // Act
      const run = await runUnderXdebug(context, {
        real,
        method: 'testTotal',
        async read({ reader }) {
          const read = await Promise.all(
            texts.map((text) => reader.at(`strrev('${text}1')`)),
          )
          for (const answer of read)
            answers.push('variable' in answer ? answer.variable.value : '')
        },
      })

      // Assert
      assert.deepEqual(
        answers.map((answer) => answer.slice(0, 4)),
        Array.from('abcdefghijkl', (letter) => `"1${letter}${letter}`),
      )
      assert.deepEqual(run.outcome, { kind: 'ended', exitCode: 0 })
    },
  )

  // Value: protects=the steps go where PHP code goes; fails_when=Step Over enters a call, Step Out stays, or a step runs to the end; no_claim=steps into packages.
  test(
    `${label}: steps end in the loop, in its caller and at the end`,
    {
      skip,
    },
    async (context) => {
      // Act
      const run = await runUnderXdebug(context, {
        real,
        method: 'testTotal',
        line: 7,
        atPause: (count) =>
          ({ 1: 'next', 2: 'stepIn', 3: 'stepOut' })[count] ?? 'continue',
      })

      // Assert
      assert.deepEqual(run.pauses, [
        'runner total.php:7 null',
        'runner total.php:8 0',
        'runner total.php:10 0',
        'runner CartTest.php:16 null',
      ])
      assert.deepEqual(run.outcome, { kind: 'ended', exitCode: 0 })
    },
  )

  // Value: protects=a test in a process of its own is the chosen test there as well; fails_when=its pause is passed over or belongs to the runner; no_claim=PHPUnit's template, which names the same function.
  test(
    `${label}: an isolated test pauses in its own process`,
    {
      skip,
    },
    async (context) => {
      // Act
      const run = await runUnderXdebug(context, {
        real,
        method: 'testTotal',
        isIsolated: true,
      })

      // Assert
      assert.deepEqual(run.pauses, [
        'isolated-test total.php:10 0',
        'isolated-test total.php:10 3',
      ])
      assert.equal(run.stdout, 'total 7\n')
      assert.deepEqual(run.outcome, { kind: 'ended', exitCode: 0 })
    },
  )

  // Value: protects=a real fork, which has the test's object on its stack, takes no pause, and its SIGKILL is no failure; fails_when=it pauses, the test does not, or the run reads as lost; no_claim=forks that go on after the test.
  test(
    `${label}: a fork passes the stop and the test pauses there`,
    {
      skip: skip || (real.hasPcntl ? false : 'this PHP has no pcntl'),
    },
    async (context) => {
      // Act
      const run = await runUnderXdebug(context, { real, method: 'testForks' })

      // Assert
      assert.deepEqual(run.pauses, ['runner total.php:10 0'])
      assert.equal(run.passed.at(-1)?.count, 3)
      assert.equal(run.stdout, 'total 6\n')
      assert.deepEqual(run.outcome, { kind: 'ended', exitCode: 0 })
    },
  )

  // Value: protects=a program that calls xdebug_break itself is not paused by it: nobody asked for that pause; fails_when=the editor pauses there; no_claim=nothing more.
  test(
    `${label}: a program’s own xdebug_break is no pause`,
    {
      skip,
    },
    async (context) => {
      // Act
      const run = await runUnderXdebug(context, { real, method: 'testBreaks' })

      // Assert
      assert.deepEqual(run.pauses, ['runner total.php:10 0'])
      assert.deepEqual(run.outcome, { kind: 'ended', exitCode: 0 })
    },
  )

  // Value: protects=a test that fails gives PHPUnit's code, and a PHP that is killed gives its own with a note; fails_when=one of the two is another end; no_claim=PHPUnit's report.
  test(
    `${label}: a failed test and a killed PHP keep their exit codes`,
    {
      skip,
    },
    async (context) => {
      // Act
      const failed = await runUnderXdebug(context, {
        real,
        method: 'testFails',
      })
      const killed = await runUnderXdebug(context, { real, method: 'testDies' })

      // Assert
      assert.deepEqual(failed.outcome, { kind: 'ended', exitCode: 1 })
      assert.deepEqual(killed.outcome, {
        kind: 'ended',
        exitCode: 137,
        isEndUnseen: true,
      })
    },
  )

  // Value: protects=a stop on a line whose code went away since the check pauses nowhere; fails_when=it pauses on the next line that holds code; no_claim=a file that changes back.
  test(
    `${label}: a stop on a line without code is taken back`,
    {
      skip,
    },
    async (context) => {
      // Act
      const run = await runUnderXdebug(context, {
        real,
        method: 'testTotal',
        line: 9,
      })

      // Assert
      assert.deepEqual(run.pauses, [])
      assert.deepEqual(run.passed, [])
      assert.equal(run.console.length, 1)
      assert.deepEqual(run.outcome, { kind: 'ended', exitCode: 0 })
    },
  )

  // Value: protects=the learner's two breakpoints on one line, of which Xdebug takes one, cost the test nothing; fails_when=the run ends before the test, or the stop does not pause; no_claim=which breakpoint the editor names.
  test(
    `${label}: two breakpoints on one line leave the test and its stop as they are`,
    {
      skip,
    },
    async (context) => {
      // Act
      const run = await runUnderXdebug(context, {
        real,
        method: 'testTotal',
        breakpoints: {
          'App.tsx': [
            { line: 3, column: 4 },
            { line: 3, column: 20 },
          ],
          'total.php': [{ line: 10, column: 9 }],
        },
      })

      // Assert: the breakpoint inside the line pauses in the data provider too.
      assert.deepEqual(run.pauses, [
        'runner total.php:10 0',
        'runner total.php:10 1',
        'runner total.php:10 0',
        'runner total.php:10 3',
      ])
      assert.deepEqual(run.console, [])
      assert.deepEqual(run.outcome, { kind: 'ended', exitCode: 0 })
    },
  )

  // Value: protects=a test pauses although the learner's php.ini preloads a script: PHP connects for that one first, then for the test, from one process; fails_when=the second connection is refused and the test runs unseen; no_claim=a PHP whose OPcache is not loaded, which preloads nothing.
  test(
    `${label}: a test pauses behind a preload script`,
    {
      skip,
    },
    async (context) => {
      // Act
      const run = await runUnderXdebug(context, {
        real,
        method: 'testTotal',
        settings: [
          'opcache.enable=1',
          'opcache.enable_cli=1',
          'opcache.preload="PROJECT/preload.php"',
        ],
      })

      // Assert
      assert.deepEqual(run.pauses, [
        'runner total.php:10 0',
        'runner total.php:10 3',
      ])
      assert.deepEqual(run.outcome, { kind: 'ended', exitCode: 0 })
    },
  )

  // Value: protects=Stop at a pause ends PHP and leaves nothing; fails_when=PHP runs on to its end without a debugger, or a process is left; no_claim=the run's folder.
  test(
    `${label}: Stop at a pause leaves no PHP`,
    {
      skip,
    },
    async (context) => {
      // Act
      const { outcome, stdout, server } = await runUnderXdebug(context, {
        real,
        method: 'testTotal',
        isIsolated: true,
        atPause: () => 'terminate',
      })

      // Assert
      assert.deepEqual(outcome, { kind: 'stopped', exitCode: 143 })
      assert.doesNotMatch(stdout, /7/)
      await waitUntil(() => server.isTreeGone(), 'the end of the group')
    },
  )
}
