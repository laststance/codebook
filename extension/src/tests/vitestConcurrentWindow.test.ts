import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'

import {
  parseVitestFrameEvaluateResult,
  parseVitestTestWindow,
  VITEST_TEST_WINDOW_EXPRESSION,
  VITEST_TEST_WINDOW_JSON_EXPRESSION,
  type VitestTestWindow,
} from '../utils/vitestTestWindow'

/** What a pause answers when another concurrent test may share Vitest's worker state. */
const SHARED_STATE: VitestTestWindow = {
  kind: 'absent',
  reason:
    'Vitest worker state is shared across concurrent tests and cannot confirm the paused test identity',
}

/** A task of the stand-in test file, with the fields Vitest 3 to 5 keep on it. */
type Task = {
  type: string
  name: string
  mode: string
  concurrent?: boolean
  filepath?: string
  suite?: Task
  file?: Task
  tasks?: Task[]
  result?: Record<string, unknown>
}

/** Builds the file `makePgArray.test.ts` with one `describe.concurrent` suite of three tests, each in the given mode, as Vitest leaves them after `--testNamePattern`. */
function concurrentFile(modes: [string, string, string]) {
  const file: Task = {
    type: 'suite',
    name: 'makePgArray.test.ts',
    mode: 'run',
    filepath: '/repo/tests/makePgArray.test.ts',
    tasks: [],
  }
  file.file = file
  const suite: Task = {
    type: 'suite',
    name: 'makePgArray',
    mode: 'run',
    concurrent: true,
    file,
    tasks: [],
  }
  file.tasks = [suite]
  const [simple, quoted, empty] = [
    'parses simple 1D array',
    'parses array with quoted values',
    'parses empty array',
  ].map((name, index): Task => ({
    type: 'test',
    name,
    mode: modes[index]!,
    concurrent: true,
    file,
    suite,
    // Vitest gives a skipped test no running result.
    ...(modes[index] === 'skip' || modes[index] === 'todo'
      ? {}
      : { result: { state: 'run', repeatCount: 0, retryCount: 0 } }),
  }))
  suite.tasks = [simple!, quoted!, empty!]
  return { file, suite, simple: simple!, quoted: quoted!, empty: empty! }
}

/** Reads the window of a pause while `current` is Vitest's current task, over both routes Codebook uses. */
function windowOf(current: Task): VitestTestWindow | undefined {
  const context = vm.createContext({ __vitest_worker__: { current } })
  const overCdp = parseVitestTestWindow(
    vm.runInContext(VITEST_TEST_WINDOW_EXPRESSION, context),
  )
  const onFrame = parseVitestFrameEvaluateResult(
    vm.runInContext(VITEST_TEST_WINDOW_JSON_EXPRESSION, context),
  )
  assert.deepEqual(onFrame, overCdp)
  return overCdp
}

// Value: protects=a test inside describe.concurrent (drizzle-orm's makePgArray) can be explained live when the cited title leaves it the only test that runs; fails_when=every concurrent test is refused, as in candidate 5f1c1c968; no_claim=what Vitest itself writes into a task's mode (measured on Vitest 3.1.4 and 5.1.1 by an E1 probe)
test('a concurrent test that runs alone in its file is confirmed as the cited test', () => {
  // Arrange
  const { quoted } = concurrentFile(['skip', 'run', 'todo'])

  // Act
  const window = windowOf(quoted)

  // Assert
  assert.deepEqual(window, {
    kind: 'test',
    titlePath: ['makePgArray', 'parses array with quoted values'],
    filepath: '/repo/tests/makePgArray.test.ts',
  })
})

// Value: protects=a pause is never attributed to the cited test while a second concurrent test may have replaced Vitest's current task; fails_when=two running tests, one of them still queued or in an unknown mode, are confirmed; no_claim=none beyond protects
test('a concurrent test is refused while another test of its file can run beside it', () => {
  // Arrange
  const bothRun = concurrentFile(['run', 'run', 'skip'])
  const oneWaits = concurrentFile(['queued', 'run', 'skip'])
  const unknownMode = concurrentFile(['skip', 'run', 'later'])

  // Act
  const windows = [bothRun.quoted, oneWaits.quoted, unknownMode.quoted].map(
    windowOf,
  )

  // Assert
  assert.deepEqual(windows, [SHARED_STATE, SHARED_STATE, SHARED_STATE])
})

// Value: protects=a task list that does not hold the current test as its one running test proves nothing; fails_when=a file without tasks, a missing file or another running test counts as "alone"; no_claim=none beyond protects
test('a concurrent test that its file does not list as the only running test is refused', () => {
  // Arrange
  const unlisted = concurrentFile(['skip', 'run', 'skip'])
  unlisted.file.tasks = []
  const withoutFile = concurrentFile(['skip', 'run', 'skip'])
  delete withoutFile.quoted.file
  const otherRuns = concurrentFile(['run', 'skip', 'skip'])

  // Act
  const windows = [unlisted.quoted, withoutFile.quoted, otherRuns.quoted].map(
    windowOf,
  )

  // Assert
  assert.deepEqual(windows, [SHARED_STATE, SHARED_STATE, SHARED_STATE])
})

// Value: protects=a pause in beforeAll of a describe.concurrent suite is skipped like any hook pause, so the run goes on to the cited test; fails_when=the suite's hook pause is refused although one test runs; no_claim=afterAll of a suite whose only test still runs
test('a hook pause of a concurrent suite is skipped when only the cited test runs', () => {
  // Arrange
  const { suite, quoted } = concurrentFile(['skip', 'run', 'skip'])
  delete quoted.result
  suite.result = { state: 'run', hooks: { beforeAll: 'run' } }

  // Act
  const window = windowOf(suite)

  // Assert
  assert.deepEqual(window, { kind: 'outside', phase: 'hook' })
})

// Value: protects=the afterAll of a concurrent suite whose own test ended in skip() is never told as the other suite's running test (titles ['a', 'b c'] and ['a b', 'c'] match one pattern); fails_when=a test that began and was then skipped counts as filtered out; no_claim=none beyond protects
test('a concurrent test is refused after another test of its file began and skipped itself', () => {
  // Arrange
  const { simple, quoted } = concurrentFile(['skip', 'run', 'skip'])
  simple.result = { state: 'skip', repeatCount: 0, retryCount: 0 }

  // Act
  const window = windowOf(quoted)

  // Assert
  assert.deepEqual(window, SHARED_STATE)
})

// Value: protects=a skipped suite elsewhere in the file does not refuse a concurrent test that runs alone; fails_when=a child that Vitest leaves in mode run under describe.skip counts as running; no_claim=none beyond protects
test('tests inside a skipped suite do not count as running beside a concurrent test', () => {
  // Arrange
  const { file, quoted } = concurrentFile(['skip', 'run', 'skip'])
  const skippedSuite: Task = {
    type: 'suite',
    name: 'old driver',
    mode: 'skip',
    file,
    tasks: [{ type: 'test', name: 'connects', mode: 'run', file }],
  }
  file.tasks = [...(file.tasks ?? []), skippedSuite]

  // Act
  const window = windowOf(quoted)

  // Assert
  assert.equal(window?.kind, 'test')
})

// Value: protects=reading the pause changes no assertion of the studied test; fails_when=the expression calls Array.isArray, which the test may spy on; no_claim=spies on other globals (covered in vitest3Support.test.ts)
test('reading a concurrent pause calls no spy on Array.isArray', () => {
  // Arrange
  const { quoted } = concurrentFile(['skip', 'run', 'skip'])
  const context = vm.createContext({
    __vitest_worker__: { current: quoted },
    calls: 0,
  })
  vm.runInContext(
    'Array.isArray = () => { calls++; return false }; undefined',
    context,
  )

  // Act
  const window = parseVitestTestWindow(
    vm.runInContext(VITEST_TEST_WINDOW_EXPRESSION, context),
  )

  // Assert
  assert.equal(window?.kind, 'test')
  assert.equal(vm.runInContext('calls', context), 0)
})

// Value: protects=a cyclic or very large task tree cannot hold the paused debugger or fill its memory; fails_when=the walk does not end, confirms the test, or keeps adding children past its limit; no_claim=the time the bound takes
test('a concurrent test in a task tree without an end is refused within the task limit', () => {
  // Arrange
  const { suite, quoted } = concurrentFile(['skip', 'skip', 'skip'])
  let childReads = 0
  suite.tasks = new Proxy(
    Array.from({ length: 12 }, () => suite),
    {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) childReads++
        return Reflect.get(target, key, receiver)
      },
    },
  )

  // Act
  const window = windowOf(quoted)

  // Assert
  assert.deepEqual(window, SHARED_STATE)
  // Both routes walk the tree once each, up to 20,000 tasks.
  assert.ok(childReads <= 40_000, `${childReads} children were read`)
})
