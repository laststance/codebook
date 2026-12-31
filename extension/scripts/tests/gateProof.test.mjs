import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { checkGateSummary } from '../merge-pr.mjs'
import { killProcessIds } from '../utils/killProcessIds.mjs'

import {
  endProcessesAfter,
  processRuns,
  readNotedPids,
} from './utils/endProcessesAfter.mjs'
import {
  busyTest,
  hangingTest,
  leftOf,
  logsOf,
  makeGatedRepository,
  passingTest,
  readSummary,
  startGate,
  waitWhileGateRuns,
} from './utils/gatedRepository.mjs'

// What a pass of the gate proves: each test here is a way in which it once passed for something that did not run, did not finish, or ran on other files (Issue 562). They start a copy of the gate as a process (gatedRepository.mjs).
const isWindows = process.platform === 'win32'

/** The line of the fixture's two script tests, which pass. */
const SCRIPT_TESTS_PASSED =
  '05-package-tests script tests: tests=2 pass=2 fail=0 cancelled=0 skipped=0 todo=0'

/** The first lines of a made-up compiled test that is told how often it has run by a file outside every checkout. */
const COUNTED_TEST_HEAD = `const { test } = require('node:test')
const { existsSync, writeFileSync } = require('node:fs')
`

// Value: protects=a suite in which every test runs: an option of the environment that leaves tests out never reaches the runner; fails_when=the gate hands its NODE_OPTIONS on, so that the failing test here is skipped and its file passes; no_claim=options a package script sets for itself
test(
  'a gate started with a test runner option in NODE_OPTIONS runs every test all the same',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const { root, head } = await makeGatedRepository(context, () => ({
      main: {
        'extension/src/tests/amount.test.ts': `require('node:test').test('adds', () => { throw new Error('wrong sum') })\n`,
      },
    }))

    // Act
    const { code } = await startGate(context, root, {
      environment: { NODE_OPTIONS: '--test_skip_pattern=.' },
    }).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual((await readSummary(root, head)).slice(6), [
      '04-suite failed alone too: amount.test.ts',
      '04-suite exit=1',
      SCRIPT_TESTS_PASSED,
      '05-package-tests exit=0',
      'all checks',
      `GATE: fail (04-suite) on ${head}`,
    ])
  },
)

// Value: protects=a file that throws after its last test, beside another one that failed for the load: the readable report lists only the other; fails_when=the pass of the other file passes the gate; no_claim=none beyond protects
test(
  'a test file that throws after its tests fails the gate, also when another failed file passes alone',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const { root, head } = await makeGatedRepository(context, ({ folder }) => ({
      main: {
        'extension/src/tests/amount.test.ts': busyTest(join(folder, 'suite')),
        'extension/src/tests/late.test.ts': `const { test } = require('node:test')
test('will divide', { todo: true }, () => { throw new Error('not yet') })
setTimeout(() => { throw new Error('late') }, 200)
`,
      },
    }))

    // Act
    const { code } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual((await readSummary(root, head)).slice(6, 9), [
      '04-suite passed alone: amount.test.ts',
      '04-suite failed alone too: late.test.ts',
      '04-suite exit=1',
    ])
  },
)

// Value: protects=a test that always fails from a run alone that ends with 0 before it; fails_when=the exit code of the run alone passes the file; no_claim=other ends of a process
test(
  'a test file whose process ends with 0 before its failing test, when it runs alone, fails the gate',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const { root, head } = await makeGatedRepository(context, ({ folder }) => {
      const marker = JSON.stringify(join(folder, 'first-run'))
      return {
        main: {
          'extension/src/tests/amount.test.ts': `${COUNTED_TEST_HEAD}test('starts', () => {
  if (existsSync(${marker})) process.exit(0)
  writeFileSync(${marker}, '')
})
test('adds', () => { throw new Error('wrong sum') })
`,
        },
      }
    })

    // Act
    const { code } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual((await readSummary(root, head)).slice(6, 8), [
      '04-suite ended before its tests did, alone: amount.test.ts',
      '04-suite exit=1',
    ])
  },
)

// Value: protects=the test that failed beside the others from a run alone that passes without it: skipped there while a test that was skipped before passes, or turned into a `todo`; fails_when=equal numbers of tests pass the file; no_claim=tests of one name on one line
test(
  'a test that failed and is skipped or a todo when its file runs alone fails the gate',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const { root, head } = await makeGatedRepository(context, ({ folder }) => {
      const first = JSON.stringify(join(folder, 'first'))
      const second = JSON.stringify(join(folder, 'second'))
      return {
        main: {
          'extension/src/tests/amount.test.ts': `${COUNTED_TEST_HEAD}const isAlone = existsSync(${first})
writeFileSync(${first}, '')
test('adds', { skip: isAlone }, () => { throw new Error('wrong sum') })
test('rounds', { skip: !isAlone }, () => {})
`,
          'extension/src/tests/page.test.ts': `${COUNTED_TEST_HEAD}const options = existsSync(${second}) ? { todo: true } : {}
writeFileSync(${second}, '')
test('opens', options, () => { throw new Error('no page') })
`,
        },
      }
    })

    // Act
    const { code } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual((await readSummary(root, head)).slice(6, 9), [
      '04-suite skipped other tests alone than beside the others: amount.test.ts',
      '04-suite passed 0 tests alone, but ran 1 beside the others: page.test.ts',
      '04-suite exit=1',
    ])
  },
)

// Value: protects=the merge from a trial: --allow-dirty asks for no newest main, also on a clean checkout, and its summary stands where the gate's stands; fails_when=merge-pr.mjs takes it for a gate; no_claim=the other questions of merge-pr.mjs
test(
  'merge-pr.mjs refuses what a trial on a clean checkout has passed',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const { root, head } = await makeGatedRepository(context, () => ({
      main: { 'extension/src/tests/amount.test.ts': passingTest('adds') },
    }))

    // Act
    const { code } = await startGate(context, root, {
      args: ['--allow-dirty'],
    }).ended
    const asked = checkGateSummary(
      head,
      root,
      (path) => readFile(path, 'utf8'),
      () => {},
    )

    // Assert
    assert.equal(code, 0)
    await assert.rejects(asked, { code: 'E_GATE_NOT_PASSED' })
    assert.equal(
      (await readSummary(root, head))[2],
      'Checkout: Trial (--allow-dirty)',
    )
  },
)

// Value: protects=one build for every run of a test, the runs alone and the copy for the script tests too; fails_when=a build after the first run makes a failed test pass, and the gate passes the commit by it; no_claim=a build that is taken back before the gate looks
test(
  'compiled files that change while the failed tests run alone fail the suite, and the script tests get no copy of them',
  { skip: isWindows },
  async (context) => {
    // Arrange: the suite's failed test passes alone, and writes another build while it does.
    const repository = await makeGatedRepository(context, ({ folder }) => {
      const marker = JSON.stringify(join(folder, 'suite'))
      return {
        main: {
          'extension/src/tests/amount.test.ts': `${COUNTED_TEST_HEAD}test('adds', () => {
  if (existsSync(${marker})) return writeFileSync('dist/later.js', 'a second build')
  writeFileSync(${marker}, '')
  throw new Error('no answer within 10 s')
})
`,
          'extension/scripts/tests/slot.test.mjs': busyTest(
            join(folder, 'scripts'),
          ),
        },
      }
    })
    const { root, head } = repository

    // Act
    const { code } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual((await readSummary(root, head)).slice(6), [
      '04-suite passed alone: amount.test.ts',
      '04-suite compiled files changed after the build: extension/dist/later.js',
      '04-suite exit=1',
      '05-package-tests no second look: compiled files changed after the build: extension/dist/later.js.',
      '05-package-tests exit=1',
      'all checks',
      `GATE: fail (04-suite, 05-package-tests) on ${head}`,
    ])
    assert.deepEqual(leftOf(repository), { folder: false, otherCheckouts: [] })
  },
)

// Value: protects=each script test that runs alone from what the one before it left in `dist`; fails_when=they share one copy of the build, so that a test which fails on the build passes on the changed one; no_claim=files outside `dist`
test(
  'a script test that fails on the build fails the gate, also when the one that ran alone before it changed the build',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const { root, head } = await makeGatedRepository(context, ({ folder }) => {
      const marker = JSON.stringify(join(folder, 'first-run'))
      return {
        main: {
          'extension/src/tests/amount.test.ts': passingTest('adds'),
          'extension/scripts/tests/builds.test.mjs': `import { existsSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
test('builds', () => {
  if (existsSync(${marker})) return writeFileSync('dist/later.js', '')
  writeFileSync(${marker}, '')
  throw new Error('no answer within 10 s')
})
`,
          'extension/scripts/tests/slot.test.mjs': `import { existsSync } from 'node:fs'
import { test } from 'node:test'
test('reads the build', () => {
  if (!existsSync('dist/later.js')) throw new Error('the build lacks a file')
})
`,
        },
      }
    })

    // Act
    const { code } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual((await readSummary(root, head)).slice(8, 11), [
      '05-package-tests passed alone: builds.test.mjs',
      '05-package-tests failed alone too: slot.test.mjs',
      '05-package-tests exit=1',
    ])
  },
)

// Value: protects=the running gate from a second one in its checkout, which would take its second checkout away and write into its logs; fails_when=the second gate starts; no_claim=gates in two checkouts, which share nothing
test(
  'a second gate in one checkout is refused with exit 2 and the process of the first, whose checkout stays',
  { skip: isWindows },
  async (context) => {
    // Arrange
    let pidFile
    const { root, head } = await makeGatedRepository(context, ({ folder }) => {
      pidFile = join(folder, 'pid')
      return {
        main: {
          'extension/src/tests/amount.test.ts': passingTest('adds'),
          'extension/scripts/tests/slot.test.mjs': hangingTest(pidFile),
        },
      }
    })
    endProcessesAfter(context, () => readNotedPids(pidFile), killProcessIds)
    const first = startGate(context, root)
    await waitWhileGateRuns(
      first,
      async () => (await readNotedPids(pidFile)).length > 0,
    )

    // Act
    const second = await startGate(context, root).ended

    // Assert
    assert.equal(second.code, 2, second.stdout)
    assert.equal(
      second.stderr,
      `Gate refused: another gate runs in this checkout (process ${first.child.pid}).\n`,
    )
    assert.equal(
      existsSync(join(logsOf(root, head), 'package-checkout/extension')),
      true,
    )
    const [scriptTest] = await readNotedPids(pidFile)
    assert.equal(processRuns(scriptTest), true)
    first.child.kill('SIGTERM')
    await first.ended
  },
)

// Value: protects=the merge from a verdict older than the last run: an earlier pass on the commit is gone while a gate runs, and stays gone when that gate is ended; fails_when=merge-pr.mjs still finds the pass of the earlier gate; no_claim=a gate that was refused, which leaves the pass as it is
test(
  'an earlier pass on the commit is gone as soon as a gate runs, and after that gate was ended',
  { skip: isWindows },
  async (context) => {
    // Arrange
    let pidFile
    const { root, head } = await makeGatedRepository(context, ({ folder }) => {
      pidFile = join(folder, 'pid')
      return {
        main: { 'extension/src/tests/amount.test.ts': hangingTest(pidFile) },
      }
    })
    endProcessesAfter(context, () => readNotedPids(pidFile), killProcessIds)
    const summary = join(logsOf(root, head), 'summary.txt')
    await mkdir(logsOf(root, head), { recursive: true })
    await writeFile(summary, `Checkout: clean\nGATE: pass on ${head}\n`)

    // Act
    const gate = startGate(context, root)
    await waitWhileGateRuns(
      gate,
      async () => (await readNotedPids(pidFile)).length > 0,
    )
    const isThereWhileItRuns = existsSync(summary)
    gate.child.kill('SIGTERM')
    const { code } = await gate.ended

    // Assert
    assert.equal(isThereWhileItRuns, false)
    assert.equal(code, 143)
    assert.equal(existsSync(summary), false)
  },
)

// Value: protects=a compiled test that the runner leaves out without a word, because its name reads as a pattern, and one whose process ends with 0 before its tests, both beside a file that passes; fails_when=the pass of the others passes the gate; no_claim=none beyond protects
test(
  'a test file that did not run, and one that ended before its tests did, fail the gate by name',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const { root, head } = await makeGatedRepository(context, () => ({
      main: {
        'extension/src/tests/amount.test.ts': passingTest('adds'),
        'extension/src/tests/cut.test.ts': `const { test } = require('node:test')
test('starts', () => process.exit(0))
test('adds', () => { throw new Error('wrong sum') })
`,
        'extension/src/tests/route[id].test.ts': passingTest('opens'),
      },
    }))

    // Act
    const { code } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual((await readSummary(root, head)).slice(6, 8), [
      '04-suite suite not proven: dist/tests/cut.test.js ended before its tests did, dist/tests/route[id].test.js did not run.',
      '04-suite exit=3',
    ])
  },
)

// Value: protects=the disk, Git's list of checkouts and the verdict from a check whose log cannot be written: it fails, the others end, and the summary says why; fails_when=the error ends the gate at once and leaves its second checkout and the running tests; no_claim=an error in the middle of the log
test(
  'a gate that cannot write the log of its suite fails, leaves no second checkout and says why',
  { skip: isWindows },
  async (context) => {
    // Arrange: a folder stands in the place of the log.
    const repository = await makeGatedRepository(context, () => ({
      main: { 'extension/src/tests/amount.test.ts': passingTest('adds') },
    }))
    const { root, head } = repository
    const log = join(logsOf(root, head), '04-suite.log')
    await mkdir(log, { recursive: true })

    // Act
    const { code } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual(leftOf(repository), { folder: false, otherCheckouts: [] })
    assert.deepEqual((await readSummary(root, head)).slice(6), [
      `04-suite could not run: ${log} cannot be written: EISDIR: illegal operation on a directory, open '${log}'`,
      '04-suite exit=1',
      SCRIPT_TESTS_PASSED,
      '05-package-tests exit=0',
      'all checks',
      `GATE: fail (04-suite) on ${head}`,
    ])
  },
)
