import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync } from 'node:fs'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { consoleOf } from './utils/dapClientOf'
import { folderWith } from './utils/folderWith'
import { CART, startPhpServer } from './utils/phpServerHarness'
import { untilTrue } from './utils/untilTrue'

const PAGE = '/shop/resources/js/App.tsx'

type SetBreakpoints = DebugProtocol.SetBreakpointsResponse['body']

// Value: protects=the learner's inline breakpoints, which every session of the editor gets for the whole workspace, do not end a PHP run; fails_when=two on one line are both sent, and Xdebug's refusal of the second ends the run before the test; no_claim=the real refusal (phpUnderXdebug.test.ts).
test('two breakpoints on one line of any file do not keep the test from running', async (context) => {
  // Arrange
  const { dap, told, connectRunner, stopped } = await startPhpServer(context, {
    breakpoints: [],
  })
  await dap.request('setBreakpoints', {
    source: { path: PAGE },
    breakpoints: [
      { line: 3, column: 4 },
      { line: 3, column: 20 },
    ],
  })
  await dap.request('setBreakpoints', {
    source: { path: CART },
    breakpoints: [{ line: 12, column: 9 }, { line: 12 }],
  })

  // Act
  const php = await connectRunner()
  php.breakAt(CART, 12)
  const { hitBreakpointIds } = await stopped(1)

  // Assert: the declared stop first, then the learner's inside its line.
  assert.deepEqual(php.breakpointPlaces, ['App.tsx:3', 'Cart.php:12'])
  assert.deepEqual(hitBreakpointIds, [4, 3])
  assert.deepEqual(told.outcomes, [])
})

// Value: protects=a pause at which the learner sets two breakpoints on one line goes on; fails_when=Continue is refused, also after they took one out again; no_claim=more than one process.
test('PHP goes on from a pause at which two breakpoints were set on one line', async (context) => {
  // Arrange
  const { dap, connectRunner, stopped } = await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12)
  await stopped(1)

  // Act
  await dap.request('setBreakpoints', {
    source: { path: CART },
    breakpoints: [{ line: 12 }, { line: 20 }, { line: 20, column: 30 }],
  })
  await dap.request('continue', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'PHP goes on')

  // Assert
  assert.deepEqual(php.breakpointPlaces, ['Cart.php:12', 'Cart.php:20'])
})

// Value: protects=a breakpoint Xdebug does not take costs the learner that breakpoint and no more, and they read why; fails_when=the run ends, the breakpoint still reads as one that pauses, or it is asked for again at each pause; no_claim=for which lines Xdebug refuses one.
test('a breakpoint that Xdebug refuses is shown as not taken, and the test runs', async (context) => {
  // Arrange
  const { dap, told, connect, stopped } = await startPhpServer(context, {
    breakpoints: [
      [CART, 12],
      [CART, 20],
    ],
  })
  const php = await connect()
  php.oddLines.set(20, 'refused')

  // Act
  await untilTrue(() => php.runsBy, 'PHP goes on')
  php.test = { testClass: 'Tests\\CartTest', testName: 'testTotal' }
  php.breakAt(CART, 12)
  await stopped(1)
  await dap.request('continue', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'PHP goes on again')

  // Assert
  const message =
    "PHP's Xdebug did not take the breakpoint on line 20 of Cart.php: breakpoint could not be set. Nothing pauses for it."
  assert.deepEqual(dap.bodiesOf('breakpoint'), [
    {
      reason: 'changed',
      breakpoint: { id: 2, verified: false, line: 20, message },
    },
  ])
  assert.deepEqual(consoleOf(dap), [message])
  assert.deepEqual(told.outcomes, [])
  assert.equal(
    php.commands.filter(
      ({ name, args }) => name === 'breakpoint_set' && args.includes('20'),
    ).length,
    1,
  )
})

// Value: protects=a pause that could not be left is still the learner's to leave: only Stop would be left otherwise; fails_when=Continue is refused as "not paused" at a pause that stands; no_claim=why it failed the first time.
test('Continue works again after it failed once', async (context) => {
  // Arrange
  const { dap, server, connectRunner, stopped } = await startPhpServer(context)
  const php = await connectRunner()
  php.oddLines.set(20, 'without an id')
  php.breakAt(CART, 12)
  await stopped(1)
  const setLines = (...lines: number[]) =>
    dap.request<SetBreakpoints>('setBreakpoints', {
      source: { path: CART },
      breakpoints: lines.map((line) => ({ line })),
    })
  await setLines(12, 20)

  // Act
  const first = await dap
    .request('continue', { threadId: 1 })
    .catch((error: unknown) => error)
  const isStillPaused = server.paused !== undefined
  await setLines(12)
  await dap.request('continue', { threadId: 1 })

  // Assert
  assert.deepEqual(first, new Error('Xdebug gave a breakpoint no id.'))
  assert.equal(isStillPaused, true)
  assert.equal(await untilTrue(() => php.runsBy, 'PHP goes on'), 'run')
})

// Value: protects=a stop and a breakpoint of the learner on its line, set under another address of the file, are both named where they count: in the test the pause names both, in a fork it is the learner's and the stop is counted as run over; fails_when=one hides the other, or the count forgets the fork; no_claim=whose pause the first one is (vscodeRustLldbDebugger).
test('a stop and the learner’s breakpoint on its line under another address both count', async (context) => {
  // Arrange
  const { at, dispose } = await folderWith({
    'packages/cart/Cart.php': '<?php\n$sum = 1;\n',
  })
  context.after(dispose)
  mkdirSync(at('vendor'))
  symlinkSync('../packages/cart', at('vendor/cart'))
  const real = at('packages/cart/Cart.php')
  const { dap, told, connect, connectRunner, otherProcesses, stopped } =
    await startPhpServer(context, {
      stops: [{ index: 0, realPath: real, line: 2 }],
      breakpoints: [
        [at('vendor/cart/Cart.php'), 2],
        [real, 2],
      ],
    })
  const php = await connectRunner()
  const fork = await connect({
    processId: otherProcesses[0]!,
    stack: [{ where: 'pcntl_fork', path: real, line: 1 }],
  })
  await untilTrue(() => fork.runsBy, 'the fork goes on')

  // Act
  fork.breakAt(real, 2)
  const inFork = await stopped(1)
  await dap.request('continue', { threadId: 2 })
  php.breakAt(real, 2)
  const inTest = await stopped(2)

  // Assert
  assert.deepEqual(php.breakpointPlaces, ['Cart.php:2'])
  assert.deepEqual(inFork.hitBreakpointIds, [1])
  assert.deepEqual(told.passed, [{ stopIndex: 0, count: 1 }])
  assert.deepEqual(inTest.hitBreakpointIds, [2, 1])
})
