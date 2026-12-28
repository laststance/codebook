import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type { PhpCall, PhpRunningCopies } from '../phpDebugTypes'

import { consoleOf } from './utils/dapClientOf'
import { CART, standInReader, startPhpServer } from './utils/phpServerHarness'
import { untilTrue } from './utils/untilTrue'

/** What a library runs in place of the cart: its lines begin two lines later in the file somebody wrote. */
const COPY = '/shop/storage/copies/1f3870be.php'
const LINES_ABOVE = 2

/** A library that runs a copy of the cart; while it holds other code, nobody knows its lines. */
const libraryWithCopy = (state = { holdsCart: true }): PhpRunningCopies => ({
  copiesOf: (path, line) =>
    path === CART ? [{ path: COPY, line: line - LINES_ABOVE }] : [],
  sourceOf: (place) =>
    place.path === COPY && state.holdsCart
      ? { path: CART, line: place.line + LINES_ABOVE }
      : place,
})

type Frames = DebugProtocol.StackTraceResponse['body']['stackFrames']
const placeOf = ({ source, line }: Frames[number]): string =>
  `${source?.path}:${line}`

// Value: protects=the editor shows the file somebody wrote for every frame, while the reader finds the frames by the places PHP itself tells: with the shown ones it would take the arguments of another call of the same function; fails_when=the copy is shown, or the reader gets lines that PHP's own trace does not hold; no_claim=which library makes copies.
test('a pause in a copy shows the file somebody wrote, and its values are read by the places PHP tells', async (context) => {
  // Arrange
  const read: PhpCall[] = []
  const { dap, connectRunner, stopped } = await startPhpServer(context, {
    target: {
      copies: libraryWithCopy(),
      createReader(evaluator) {
        read.push(
          ...evaluator.stack.map(({ where, line }) => ({ where, line })),
        )
        return standInReader(evaluator)
      },
    },
  })
  const php = await connectRunner()

  // Act
  php.load(COPY)
  php.breakAt(COPY, 10, [{ where: 'Shop\\Cart->pay', path: COPY, line: 40 }])
  const { hitBreakpointIds } = await stopped(1)
  const { stackFrames } = await dap.request<{ stackFrames: Frames }>(
    'stackTrace',
    { threadId: 1 },
  )

  // Assert
  assert.deepEqual(php.breakpointPlaces, ['Cart.php:12', '1f3870be.php:10'])
  assert.deepEqual(hitBreakpointIds, [1])
  assert.deepEqual(stackFrames.map(placeOf), [`${CART}:12`, `${CART}:42`])
  assert.deepEqual(read, [
    { where: 'Shop\\Cart->total', line: 10 },
    { where: 'Shop\\Cart->pay', line: 40 },
  ])
})

// Value: protects=the learner is told why a stop is not shown when the application runs other code than the file they read; fails_when=the pause shows a line that did not run, or the stop is missing without a word; no_claim=how the copy came to differ.
test('a stop whose copy holds other code is taken back with a sentence', async (context) => {
  // Arrange
  const { dap, connectRunner } = await startPhpServer(context, {
    target: { copies: libraryWithCopy({ holdsCart: false }) },
  })
  const php = await connectRunner()

  // Act
  php.load(COPY)
  php.breakAt(COPY, 10)
  await untilTrue(() => php.runsBy, 'PHP goes on')

  // Assert
  const message =
    'The application runs a copy of Cart.php that holds other code than the file, so line 12 cannot be shown as it runs. This stop is not shown.'
  assert.deepEqual(dap.bodiesOf('breakpoint'), [
    {
      reason: 'changed',
      breakpoint: { id: 1, verified: false, line: 12, message },
    },
  ])
  assert.deepEqual(consoleOf(dap), [message])
  assert.deepEqual(dap.bodiesOf('stopped'), [])
  assert.deepEqual(php.breakpointPlaces, [])
})

// Value: protects=a stop pauses in the file itself when Xdebug does not take it in the copy, at every pass, and the learner reads which line is run past; fails_when=one refused place takes the other away; no_claim=why Xdebug refuses a line.
test('a stop that Xdebug refuses in the copy still pauses in the file', async (context) => {
  // Arrange
  const { dap, connect, stopped } = await startPhpServer(context, {
    breakpoints: [
      [CART, 12],
      [CART, 20],
    ],
    target: { copies: libraryWithCopy() },
  })
  const php = await connect()
  php.oddLines.set(18, 'refused')
  await untilTrue(() => php.runsBy, 'PHP goes on')

  // Act
  php.breakAt(CART, 20)
  const { hitBreakpointIds } = await stopped(1)
  await dap.request('continue', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'PHP goes on again')

  // Assert
  assert.deepEqual(hitBreakpointIds, [2])
  assert.deepEqual(dap.bodiesOf('breakpoint'), [])
  assert.deepEqual(consoleOf(dap), [
    "PHP's Xdebug did not take the breakpoint on line 18 of 1f3870be.php: breakpoint could not be set. This PHP process runs past that line.",
  ])
  assert.deepEqual(php.breakpointPlaces, [
    'Cart.php:12',
    '1f3870be.php:10',
    'Cart.php:20',
  ])
})

// Value: protects=a learner who marks lines in the copy itself gets their pauses, also on the line where a stop stands, and nothing pauses there once they took them out; fails_when=Xdebug's refusal of a second breakpoint on the line costs one of the two, a line of the copy pauses nobody, or a breakpoint stays behind in PHP; no_claim=what the learner looks for in a copy.
test('a learner’s breakpoints in the copy stand beside the stop of its file, and go when they are taken out', async (context) => {
  // Arrange
  const { dap, connectRunner, stopped } = await startPhpServer(context, {
    breakpoints: [
      [CART, 12],
      [COPY, 10],
      [COPY, 30],
    ],
    target: { copies: libraryWithCopy() },
  })
  const php = await connectRunner()
  const before = [...php.breakpointPlaces]
  const goOn = async (): Promise<void> => {
    await dap.request('continue', { threadId: 1 })
    await untilTrue(() => php.runsBy, 'PHP goes on')
  }

  // Act
  php.breakAt(COPY, 10)
  const onBoth = await stopped(1)
  await goOn()
  php.breakAt(COPY, 30)
  const onOwn = await stopped(2)
  for (const path of [CART, COPY])
    await dap.request('setBreakpoints', { source: { path }, breakpoints: [] })
  await goOn()

  // Assert
  assert.deepEqual(before, [
    'Cart.php:12',
    '1f3870be.php:10',
    '1f3870be.php:30',
  ])
  assert.deepEqual(onBoth.hitBreakpointIds, [1, 2])
  assert.deepEqual(onOwn.hitBreakpointIds, [3])
  assert.deepEqual(php.breakpointPlaces, [])
})
