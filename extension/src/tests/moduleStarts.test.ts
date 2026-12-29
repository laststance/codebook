import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { moduleStartPatternOf } from '../utils/moduleStartPatternOf'

import { OPEN, pageStopsRun } from './utils/pageStopsRunHarness'

const PAGE = 'webpack-internal:///(app-pages-browser)'

for (const [says, path, addresses] of [
  [
    'in either spelling of the browser',
    'components/order-form.tsx',
    [
      `${PAGE}/./components/order-form.tsx`,
      `${PAGE}/components/order-form.tsx`,
    ],
  ],
  [
    'in folders with brackets and parentheses, also encoded',
    'app/(shop)/orders/[id]/form.tsx',
    [
      `${PAGE}/./app/(shop)/orders/[id]/form.tsx`,
      `${PAGE}/app/(shop)/orders/%5Bid%5D/form.tsx`,
    ],
  ],
  [
    'outside the application’s folder',
    '../../packages/ui/button.tsx',
    [`${PAGE}/../../packages/ui/button.tsx`, `${PAGE}/packages/ui/button.tsx`],
  ],
  [
    'of the Pages Router, with letters an address may hold encoded',
    'src/pages/予約/[id].tsx',
    [
      'webpack-internal:///(pages-dir-browser)/./src/pages/予約/[id].tsx',
      'webpack-internal:///./src/pages/%E4%BA%88%E7%B4%84/%5Bid%5D.tsx',
    ],
  ],
] as const)
  // Value: protects=the page is held at the start of the very module in which a stop waits; fails_when=the address is written otherwise, and the first drawing races the debugger
  test(`the start of a file’s module is known ${says}`, () => {
    // Arrange
    const pattern = new RegExp(moduleStartPatternOf(path))

    // Act
    const known = addresses.map((address) => pattern.test(address))

    // Assert
    assert.deepEqual(known, [true, true])
  })

// Value: protects=the pause belongs to the module and not to the loader that Next runs before it, nor to React’s copy or a file whose path ends alike; fails_when=one of them takes the pause, and the module itself runs on
test('the start of a file’s module is not the start of a script that only names the file', () => {
  // Arrange
  const pattern = new RegExp(moduleStartPatternOf('components/order-form.tsx'))

  // Act
  const known = [
    `${PAGE}/node_modules/next/dist/build/webpack/loaders/next-flight-client-entry-loader.js?modules=%7B%22request%22%3A%22%2Fshop%2Fcomponents%2Forder-form.tsx%22%7D&server=false!`,
    `about://React/Server/${PAGE}/components/order-form.tsx?3`,
    `${PAGE}/admin/components/order-form.tsx`,
  ].map((address) => pattern.test(address))

  // Assert
  assert.deepEqual(known, [false, false, false])
})

// Value: protects=the first drawing of a later page stops at its line, however fast it comes; fails_when=the page goes on from the start of the module before the debugger has placed the stop there, or the run takes that pause for a stop nobody declared and ends
test('the page is held at the start of a stop’s module until the debugger has placed the stop', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()
  run.follow('22', '/orders/new').answer()

  // Act
  const start = await run.pauseAtStartOfForm()
  await sleep(200)
  const letGoBefore = run.journaled('breakpoint.module-start')
  start.placeStops()
  await waitUntil(
    () => run.journaled('breakpoint.module-start').length === 1,
    'the page was let go on',
  )
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.deepEqual(letGoBefore, [])
  assert.deepEqual(run.journaled('breakpoint.module-start'), [
    { declaredIndexes: [0] },
  ])
  assert.equal(pause.page?.path, '/orders/new')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=a run on a busy machine, where the debugger's word that the page stands overtakes the runtime's news of what came before; fails_when=the word is taken for one about the loader, and the run ends for a stop nobody declared
test('the page’s stop at the start of a module is matched with its own pause, also when the pause at Next’s loader is still held', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()
  run.follow('22', '/orders/new').answer()

  // Act
  const start = await run.pauseAtStartOfForm('form', { behindLoader: true })
  start.placeStops()
  await waitUntil(
    () => run.journaled('breakpoint.module-start').length === 1,
    'the page was let go on',
  )
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.equal(pause.page?.path, '/orders/new')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=the page opens without a second of waiting when the next operation has its own stop in the same file; fails_when=that stop, which is not set yet, is waited for
test('a stop of a later operation in the same file does not hold the page', async (context) => {
  // Arrange
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN, { ...OPEN, title: 'Send', page: '/orders/new' }],
      stopOperations: [1, 2],
      stopPages: ['/orders/new', '/orders/new'],
    },
    {},
    [
      {
        line: 1,
        column: 1,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
  )
  await run.operate()
  run.follow('22', '/orders/new').answer()

  // Act
  const start = await run.pauseAtStartOfForm()
  start.placeStops()
  await waitUntil(
    () => run.journaled('breakpoint.module-start').length === 1,
    'the page was let go on',
    500,
  )

  // Assert
  assert.deepEqual(run.journaled('breakpoint.module-start'), [
    { declaredIndexes: [0] },
  ])
})

// Value: protects=a page of thousands of modules opens as fast as without the run; fails_when=the debugger pauses before each of its scripts
test('a run with stops in later pages alone lets the debugger pause at no other script', async (context) => {
  // Act
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })

  // Assert
  assert.deepEqual(
    run.launchConfigurations.map(
      ({ pauseForSourceMap, perScriptSourcemaps }) => ({
        pauseForSourceMap,
        perScriptSourcemaps,
      }),
    ),
    [{ pauseForSourceMap: undefined, perScriptSourcemaps: 'yes' }],
  )
})
