import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { killProcessIds } from '../utils/killProcessIds.mjs'
import { packageGitOptions } from '../utils/packageGitOptions.mjs'

import {
  endProcessesAfter,
  processRuns,
  readNotedPids,
} from './utils/endProcessesAfter.mjs'
import {
  busyTest,
  hangingTest,
  makeGatedRepository,
  meetingTest,
  passingTest,
  startGate,
} from './utils/gatedRepository.mjs'

// These tests start a copy of the gate as a process, in a small repository of their own (gatedRepository.mjs). The gate stands on POSIX: it needs `sh` and signals.
const isWindows = process.platform === 'win32'

/** How long a test waits until a gate runs the tests of its fixture, which takes seconds, also on a busy machine. */
const WAIT_MS = 120_000

/** Waits until a condition holds, 120 s at most and only while the gate runs. @example await waitWhileGateRuns(gate, () => existsSync(pidFile)) */
async function waitWhileGateRuns(gate, holds) {
  for (const until = Date.now() + WAIT_MS; !(await holds());) {
    // A gate that has ended never gets there: its own words say why.
    if (gate.child.exitCode !== null || Date.now() > until) {
      gate.child.kill('SIGTERM')
      const { stdout, stderr } = await gate.ended
      throw new Error(`The gate did not run the tests:\n${stdout}${stderr}`)
    }
    await delay(20)
  }
}

/** The folder a gate of the fixture writes its logs to. @example logsOf('/tmp/x/gated', '9f2c1a7b…') // => '/tmp/x/gated/artifacts/gate/9f2c1a7b' */
function logsOf(root, head) {
  return join(root, 'artifacts/gate', head.slice(0, 8))
}

/** Reads a gate's summary without the times of its lines, which differ from run to run. @example await readSummary(root, head) // => ['HEAD 9f2c…', …, '03-build exit=0', …] */
async function readSummary(root, head) {
  return (await readFile(join(logsOf(root, head), 'summary.txt'), 'utf8'))
    .trimEnd()
    .split('\n')
    .map((line) => line.replace(/ seconds=.*$/, ''))
}

/** Says what is left of the gate's second checkout: its folder, and every checkout Git lists besides the gated one. @example leftOf(repository) // => { folder: false, otherCheckouts: [] } */
function leftOf({ root, head, git }) {
  return {
    folder: existsSync(join(logsOf(root, head), 'package-checkout')),
    otherCheckouts: git('worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .slice(1),
  }
}

// Value: protects=the time of the gate and the suite's build: the script tests run at the same time as the suite, in a checkout that is gone afterwards, on a copy of the build, and what they write to `dist` never reaches the gated one; fails_when=the two run one after another (each waits for the other here), the script tests write into the gated checkout, or their checkout stays; no_claim=the real package scripts and their time
test(
  'a gate runs the suite and the script tests at the same time, and leaves the gated checkout and its build as they were',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const suiteTest = ({ folder }) =>
      meetingTest(join(folder, 'suite-runs'), join(folder, 'scripts-run'))
    const repository = await makeGatedRepository(context, ({ folder }) => ({
      main: {
        'extension/src/tests/amount.test.ts': suiteTest({ folder }),
        'extension/scripts/tests/slot.test.mjs': meetingTest(
          join(folder, 'scripts-run'),
          join(folder, 'suite-runs'),
        ),
        'extension/scripts/tests/package.test.mjs': `import { writeFileSync } from 'node:fs'
import { test } from 'node:test'
test('packs', () => {
  writeFileSync('dist/tests/amount.test.js', 'another build')
  writeFileSync(${JSON.stringify(join(folder, 'package-folder'))}, process.cwd())
})
`,
      },
    }))
    const { root, folder, head, git } = repository

    // Act
    const { code, stdout, stderr } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 0, `${stdout}${stderr}`)
    assert.deepEqual(await readSummary(root, head), [
      `HEAD ${head}`,
      `Logs in ${logsOf(root, head)}`,
      'Checkout: clean',
      '01-format-check exit=0',
      '02-health-static exit=0',
      '03-build exit=0',
      '04-suite suite: tests=1 pass=1 fail=0 cancelled=0 skipped=0 todo=0',
      '04-suite exit=0',
      '05-package-tests exit=0',
      'all checks',
      `GATE: pass on ${head}`,
    ])
    assert.equal(
      await readFile(join(folder, 'package-folder'), 'utf8'),
      join(logsOf(root, head), 'package-checkout/extension'),
    )
    assert.equal(
      await readFile(join(root, 'extension/dist/tests/amount.test.js'), 'utf8'),
      suiteTest({ folder }),
    )
    assert.equal(git('status', '--porcelain'), '')
    assert.deepEqual(leftOf(repository), { folder: false, otherCheckouts: [] })
  },
)

// Value: protects=the gate and CI trying the same files: CI tries GitHub's merge of the branch into the newest main; fails_when=a branch that lacks a commit of main starts the checks, or the gate judges by the main it fetched some day before; no_claim=what CI checks out
test(
  'a branch without the newest main is refused with exit 2 before any check',
  { skip: isWindows },
  async (context) => {
    // Arrange: main moves on in the remote alone.
    const { root, folder } = await makeGatedRepository(context, () => ({
      main: { 'extension/src/tests/amount.test.ts': passingTest('adds') },
    }))
    const remote = (...args) =>
      execFileSync(
        'git',
        args,
        packageGitOptions(join(folder, 'origin.git')),
      ).trim()
    const newer = remote(
      '-c',
      'user.name=Gate Test',
      '-c',
      'user.email=gate@example.invalid',
      'commit-tree',
      'main^{tree}',
      '-p',
      'main',
      '-m',
      'newer',
    )
    remote('update-ref', 'refs/heads/main', newer)

    // Act
    const { code, stdout, stderr } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 2)
    assert.equal(
      stderr,
      'Gate refused: this branch lacks the newest main; bring it up to date (git merge origin/main), so that CI and the gate try the same files.\n',
    )
    assert.equal(stdout, '')
    assert.equal(existsSync(join(root, 'artifacts')), false)
  },
)

// Value: protects=the owner's rule that a test which fails only for the load counts as passed, for the suite and for the script tests, without a second gate; fails_when=such a file fails the gate, the summary does not name it, or the script test runs again in a checkout that is gone or without the build the package test took away; no_claim=how busy a machine has to be
test(
  'a test file of the suite and one of the scripts that fail beside the others and pass alone pass the gate, and the summary names both',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const repository = await makeGatedRepository(context, ({ folder }) => ({
      main: {
        'extension/src/tests/amount.test.ts': busyTest(join(folder, 'suite')),
        'extension/src/tests/other.test.ts': passingTest('stays'),
        'extension/scripts/tests/slot.test.mjs': `${busyTest(join(folder, 'scripts'))}test('reads the build', () => {
  if (!existsSync('dist/tests/amount.test.js')) throw new Error('no build')
})
`,
        // As the real one does, which builds in the place of the finished build.
        'extension/scripts/tests/package.test.mjs': `import { rmSync } from 'node:fs'
import { test } from 'node:test'
test('packs', () => rmSync('dist', { recursive: true }))
`,
      },
    }))
    const { root, head } = repository

    // Act
    const { code, stdout, stderr } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 0, `${stdout}${stderr}`)
    assert.deepEqual((await readSummary(root, head)).slice(6), [
      '04-suite passed alone: amount.test.ts',
      '04-suite exit=0',
      '05-package-tests passed alone: slot.test.mjs',
      '05-package-tests exit=0',
      'all checks',
      `GATE: pass on ${head}`,
    ])
    const aloneLog = await readFile(
      join(logsOf(root, head), '04-suite-alone.log'),
      'utf8',
    )
    assert.match(aloneLog, /ℹ tests 1\n/)
    assert.deepEqual(leftOf(repository), { folder: false, otherCheckouts: [] })
  },
)

// Value: protects=a branch from its own slow or racing test: such a file has to pass beside the others; fails_when=a file the branch changed passes the gate by a run alone; no_claim=a harness or product file the branch changed
test(
  'a test file the branch changed fails the gate although it passes alone',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const { root, head } = await makeGatedRepository(context, ({ folder }) => ({
      main: { 'extension/src/tests/amount.test.ts': passingTest('adds') },
      branch: {
        'extension/src/tests/amount.test.ts': busyTest(join(folder, 'suite')),
      },
    }))

    // Act
    const { code } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual((await readSummary(root, head)).slice(6), [
      '04-suite changed by this branch, so it has to pass beside the others: amount.test.ts',
      '04-suite exit=1',
      '05-package-tests exit=0',
      'all checks',
      `GATE: fail (04-suite) on ${head}`,
    ])
  },
)

// Value: protects=the package test, which the package script starts only after the other script tests passed: when one of those failed for the load, the package test still runs and its own failure counts; fails_when=the gate runs the package script as one command, so that the second look at the first failure passes for a package test that never ran; no_claim=what the package test holds
test(
  'a script test that passes alone does not hide a package test that fails',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const repository = await makeGatedRepository(context, ({ folder }) => ({
      main: {
        'extension/src/tests/amount.test.ts': passingTest('adds'),
        'extension/scripts/tests/slot.test.mjs': busyTest(
          join(folder, 'scripts'),
        ),
        'extension/scripts/tests/package.test.mjs': `import { test } from 'node:test'
test('packs', () => {
  throw new Error('the package lacks a file')
})
`,
      },
    }))
    const { root, head } = repository

    // Act
    const { code } = await startGate(context, root).ended

    // Assert
    assert.equal(code, 1)
    assert.deepEqual((await readSummary(root, head)).slice(8), [
      '05-package-tests passed alone: slot.test.mjs',
      '05-package-tests failed alone too: package.test.mjs',
      '05-package-tests exit=1',
      'all checks',
      `GATE: fail (05-package-tests) on ${head}`,
    ])
    assert.deepEqual(leftOf(repository), { folder: false, otherCheckouts: [] })
  },
)

// Value: protects=the suite's result from tests of other sources: a compiled test whose source was removed, and a build while the suite runs; fails_when=either of them passes the gate, or gets a second look; no_claim=changes outside `dist`
test(
  'a compiled test without its source, and a build during the suite, fail the gate with exit 2 and the file’s name',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const stale = await makeGatedRepository(context, () => ({
      main: { 'extension/src/tests/amount.test.ts': passingTest('adds') },
    }))
    await mkdir(join(stale.root, 'extension/dist/tests'), { recursive: true })
    await writeFile(
      join(stale.root, 'extension/dist/tests/removed.test.js'),
      passingTest('was removed'),
    )
    const rebuilt = await makeGatedRepository(context, () => ({
      main: {
        'extension/src/tests/amount.test.ts': `require('node:fs').writeFileSync('dist/later.js', 'a second build')\n${passingTest('adds')}`,
      },
    }))

    // Act
    const [staleGate, rebuiltGate] = await Promise.all([
      startGate(context, stale.root).ended,
      startGate(context, rebuilt.root).ended,
    ])

    // Assert
    assert.equal(staleGate.code, 1)
    assert.ok(
      (await readSummary(stale.root, stale.head)).includes('04-suite exit=2'),
    )
    assert.equal(
      await readFile(
        join(logsOf(stale.root, stale.head), '04-suite.log'),
        'utf8',
      ),
      'Gate: The compiled tests are not the test sources: not compiled [], without a source [removed].\n',
    )
    assert.equal(rebuiltGate.code, 1)
    assert.ok(
      (await readSummary(rebuilt.root, rebuilt.head)).includes(
        '04-suite exit=2',
      ),
    )
    assert.match(
      await readFile(
        join(logsOf(rebuilt.root, rebuilt.head), '04-suite.log'),
        'utf8',
      ),
      /\nGate: compiled files changed while the suite ran: extension\/dist\/later\.js\.\n$/,
    )
  },
)

for (const [signal, exitCode, situation, filesOf, isReached] of [
  [
    'SIGINT',
    130,
    'while its script tests run',
    (pidFile) => ({
      'extension/src/tests/amount.test.ts': passingTest('adds'),
      'extension/scripts/tests/slot.test.mjs': hangingTest(pidFile),
    }),
    () => true,
  ],
  [
    'SIGTERM',
    143,
    'while its suite and its script tests run',
    (pidFile) => ({
      'extension/src/tests/amount.test.ts': hangingTest(pidFile),
      'extension/scripts/tests/slot.test.mjs': hangingTest(`${pidFile}-2`),
    }),
    (printed, pidFile) => existsSync(`${pidFile}-2`),
  ],
  [
    'SIGHUP',
    129,
    'while the checkout of failed script tests waits for the suite',
    (pidFile) => ({
      'extension/src/tests/amount.test.ts': hangingTest(pidFile),
      'extension/scripts/tests/slot.test.mjs': busyTest(`${pidFile}-busy`),
    }),
    (printed) => printed.includes('05-package-tests has failed tests'),
  ],
])
  // Value: protects=the disk and Git's list of checkouts from a gate that is stopped, in each state its second checkout can be in; fails_when=the checkout, its entry in Git's list or a test process stays, or the exit code is not that of the signal; no_claim=SIGKILL, after which the next gate on the commit clears it (openOwnCheckout.test.mjs)
  test(
    `a gate that gets ${signal} ${situation} ends them, leaves no second checkout and exits with ${exitCode}`,
    { skip: isWindows },
    async (context) => {
      // Arrange
      let pidFile
      const repository = await makeGatedRepository(context, ({ folder }) => {
        pidFile = join(folder, 'pid')
        return { main: filesOf(pidFile) }
      })
      const readPids = async () => [
        ...(await readNotedPids(pidFile)),
        ...(await readNotedPids(`${pidFile}-2`)),
      ]
      endProcessesAfter(context, readPids, killProcessIds)
      const gate = startGate(context, repository.root)
      await waitWhileGateRuns(
        gate,
        async () =>
          (await readNotedPids(pidFile)).length > 0 &&
          isReached(gate.printed(), pidFile),
      )
      const hanging = await readPids()

      // Act
      gate.child.kill(signal)
      const { code } = await gate.ended

      // Assert
      assert.equal(code, exitCode)
      assert.deepEqual(hanging.filter(processRuns), [])
      assert.deepEqual(leftOf(repository), {
        folder: false,
        otherCheckouts: [],
      })
    },
  )
