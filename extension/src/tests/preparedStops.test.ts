import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  asModuleStop,
  isPhpStop,
  moduleStopsOf,
  requireModuleStop,
  type ModuleStop,
  type PhpStop,
} from '../utils/configuredBrowserRunHelpers'
import {
  isEntryBrowserStop,
  isRenderStopAfterOperation,
  isStopDueBy,
} from '../utils/stopTurnRules'

/** What {@link configuredStops} gives of a stop in PHP declared after operation 2. */
const PHP_DECLARATION = {
  participant: 'server' as const,
  source: {
    path: 'app/Http/Controllers/OrderController.php',
    hash: 'b'.repeat(64),
    line: 33,
    column: 9,
  },
  anchorIndex: 1,
  inspections: [
    { path: "$data['title']", mode: 'value' as const, required: true },
  ],
  afterOperation: 2,
}

/** That stop, as a page run on Laravel will hold it. */
const PHP_STOP: PhpStop = {
  ...PHP_DECLARATION,
  declaredIndex: 1,
  language: 'php',
  sourceText: '<?php\n',
  breakpoint: { retired: true, retire: () => undefined },
}

/** A stop in a module of the page; no test here reads its sealed module. */
const PAGE_STOP: ModuleStop = {
  participant: 'browser',
  source: {
    path: 'resources/js/form.tsx',
    hash: 'a'.repeat(64),
    line: 30,
    column: 22,
  },
  anchorIndex: 0,
  inspections: [{ path: 'title', mode: 'value', required: true }],
  declaredIndex: 0,
  get bundle(): never {
    throw new Error('not sealed in this test')
  },
  get verifier(): never {
    throw new Error('not sealed in this test')
  },
  get scan(): never {
    throw new Error('not sealed in this test')
  },
  instances: new Map(),
  unusableInstances: new Map(),
  armed: { line: 30, column: 22 },
  earliestRequestLine: 30,
  acceptsBoundLine: () => true,
  bindingRefusal: () => undefined,
}

// Value: protects=a page's script, its map or js-debug's breakpoints are never looked for at a stop in PHP, which has none, and the page's stops keep their order; fails_when=a PHP stop reaches a step that reads a module; no_claim=a run that holds both kinds, which none does yet
test('a stop in PHP is passed over by every step that reads a module', () => {
  // Arrange
  const stops = [PAGE_STOP, PHP_STOP]
  // Act
  const inModules = moduleStopsOf(stops)
  // Assert
  assert.deepEqual(stops.map(isPhpStop), [false, true])
  assert.equal(inModules.length, 1)
  assert.equal(inModules[0], PAGE_STOP)
  assert.equal(asModuleStop(PAGE_STOP), PAGE_STOP)
  assert.equal(asModuleStop(PHP_STOP), undefined)
  assert.equal(asModuleStop(undefined), undefined)
})

// Value: protects=a pause js-debug announced while the run stands at a stop in PHP ends with a clear failure and is not read as that stop's; fails_when=the step goes on without a module; no_claim=how a page run on Laravel answers such a pause
test('a pause of the page is never taken for a stop in PHP', () => {
  // Act
  const taken = (): unknown => requireModuleStop(PHP_STOP)
  const none = (): unknown => requireModuleStop(undefined)
  // Assert
  assert.equal(requireModuleStop(PAGE_STOP), PAGE_STOP)
  assert.throws(taken, /No declared stop in a module is due here/)
  assert.throws(none, /No declared stop in a module is due here/)
})

// Value: protects=a stop in PHP has its turn after its own operation like every stop, and is neither a server render of Next nor a stop of the entry load; fails_when=its turn comes early, or its unreached text speaks of a render; no_claim=when the run asks
test('a stop in PHP follows its operation and is no render of the page', () => {
  // Act
  const turns = [1, 2].map((sent) => isStopDueBy(PHP_STOP, sent))
  // Assert
  assert.deepEqual(turns, [false, true])
  assert.equal(isRenderStopAfterOperation(PHP_STOP), false)
  assert.equal(isEntryBrowserStop(PHP_STOP), false)
})
