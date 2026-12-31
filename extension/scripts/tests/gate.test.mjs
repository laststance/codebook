import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  GATE_CHECKS,
  judgeTestRuns,
  pinMismatches,
  readPins,
  runCommand,
  runGate,
} from '../gate.mjs'
import { killProcessIds } from '../utils/killProcessIds.mjs'
import { plainOutputEnvironment } from '../utils/plainOutputEnvironment.mjs'

import {
  endProcessesAfter,
  processRuns,
  readNotedPids,
  removeAfterProcessEnds,
} from './utils/endProcessesAfter.mjs'

const GATE_SCRIPT = fileURLToPath(new URL('../gate.mjs', import.meta.url))

/** Runs {@link runGate} on checks named in `codes`, each exiting with its code, with HEAD and the changes the readers answer in turn. @example await gateOver({ a: 0 }) // => { verdict: { passed: true, … }, lines: [...] } */
async function gateOver(
  codes,
  { heads = ['abc', 'abc'], changes = [[], []], isTrial = false } = {},
) {
  const lines = []
  const ran = []
  const verdict = await runGate({
    checks: Object.keys(codes).map((name) => ({ name })),
    out: '/gate-out',
    readHead: async () => heads.shift(),
    now: () => 0,
    listChanges: async () => changes.shift(),
    runCheck: async (check, logPath) => {
      ran.push([check.name, logPath])
      return { code: codes[check.name] }
    },
    print: (line) => lines.push(line),
    isTrial,
  })
  return { verdict, lines, ran }
}

// Value: protects=the gate's verdict, the reason it exists (Cycle 0058 retro: a gate that piped its summary through `tail` reported success while nine checks had failed with exit 127); fails_when=a failing check stops the later checks, or the verdict passes with a check that exited non-zero; why_new=the gate was an uncommitted shell script with no test; seam=runGate with checks and readers of the test; no_claim=the real checks' commands (their own scripts and workflows)
test('a failing check fails the gate, and every later check still runs', async () => {
  // Arrange
  const codes = { '01-a': 0, '02-b': 127, '03-c': 0 }

  // Act
  const { verdict, lines, ran } = await gateOver(codes)

  // Assert
  assert.equal(verdict.passed, false)
  assert.deepEqual(
    ran.map(([name]) => name),
    ['01-a', '02-b', '03-c'],
  )
  assert.equal(lines.at(-1), 'GATE: fail (02-b) on abc')
})

// Value: protects=a passing gate, its log per check and its verdict line; fails_when=a passing run reports fail, or a check's log is not its own file in the output folder; why_new=Cycle 0058 retro (the gate became a committed script); seam=runGate with checks of the test; no_claim=the logs' contents
test('a run whose checks all pass on an unchanged HEAD passes, with one log per check', async () => {
  // Arrange
  const codes = { '01-a': 0, '02-b': 0 }

  // Act
  const { verdict, lines, ran } = await gateOver(codes)

  // Assert
  assert.equal(verdict.passed, true)
  assert.deepEqual(ran, [
    ['01-a', '/gate-out/01-a.log'],
    ['02-b', '/gate-out/02-b.log'],
  ])
  assert.equal(lines.at(-1), 'GATE: pass on abc')
})

// Value: protects=the exact-HEAD property: a commit or an edit made while the gate runs makes its checks prove no single tree; fails_when=a run whose HEAD moved, or whose checkout changed, still passes; why_new=Cycle 0058 retro; seam=runGate with readers that answer another HEAD or other changes after the checks; no_claim=which of the checks saw which tree
test('a run during which HEAD moved or the checkout changed fails although every check passed', async () => {
  // Arrange
  const codes = { '01-a': 0 }

  // Act
  const movedHead = await gateOver(codes, { heads: ['abc', 'def'] })
  const changedTree = await gateOver(codes, {
    changes: [[], [' M README.md']],
  })

  // Assert
  assert.equal(movedHead.verdict.passed, false)
  assert.ok(movedHead.lines.includes('HEAD moved from abc to def.'))
  assert.equal(changedTree.verdict.passed, false)
  assert.ok(changedTree.lines.includes('the checkout changed during the run.'))
})

// protects=merge-pr.mjs can tell a real gate from an --allow-dirty trial run (Cycle 0068 D13): the summary's first line says the checkout was clean; fails_when=runGate drops the Checkout line or prints it after the checks; no_claim=the summary file itself (main collects the printed lines); injected listChanges stands in for git
test('a gate started on a clean checkout prints "Checkout: clean" as its first line', async () => {
  // Arrange
  const codes = { '01-a': 0 }

  // Act
  const { lines } = await gateOver(codes, { changes: [[], []] })

  // Assert
  assert.deepEqual(lines, [
    'Checkout: clean',
    '01-a exit=0 seconds=0 start=0 end=0',
    'all checks seconds=0',
    'GATE: pass on abc',
  ])
})

// Value: protects=a trial (--allow-dirty) says that it is one, also on a clean checkout, where it still skipped the question for the newest main; fails_when=the line depends on the changes alone, so a clean trial reads as a gate; no_claim=the summary file itself (gateProof.test.mjs) and what merge-pr.mjs makes of it (mergePr.test.mjs)
test('a trial prints "Checkout: Trial (--allow-dirty)" as its first line, on a clean checkout and on a changed one', async () => {
  // Arrange
  const codes = { '01-a': 0 }

  // Act
  const clean = await gateOver(codes, { isTrial: true })
  const changed = await gateOver(codes, {
    isTrial: true,
    changes: [[' M README.md'], [' M README.md']],
  })

  // Assert
  assert.equal(clean.lines[0], 'Checkout: Trial (--allow-dirty)')
  assert.equal(changed.lines[0], 'Checkout: Trial (--allow-dirty)')
})

// Value: protects=the gate on the pinned toolchain only (Cycle 0058: a version manager's shim ran the suite on Node 24.22.1 under extension/ while .node-version pinned 24.21.0, and an editor's own Node is another); fails_when=a Node or pnpm that differs from its pin passes the check, or the sentence does not name both versions; why_new=Cycle 0058 retro; seam=none; no_claim=how the running pnpm version is read
test('a Node or pnpm that differs from its pin is named with both versions', () => {
  // Arrange
  const pins = { node: '24.22.1', pnpm: '12.4.2', bun: '1.4.4' }

  // Act
  const matching = pinMismatches(pins, {
    node: '24.22.1',
    pnpm: '12.4.2',
    bun: '1.4.4',
  })
  const otherNode = pinMismatches(pins, {
    node: '24.21.0',
    pnpm: '12.4.2',
    bun: '1.4.4',
  })
  const unknownPnpm = pinMismatches(pins, {
    node: '24.22.1',
    pnpm: undefined,
    bun: '1.4.4',
  })

  // Assert
  assert.deepEqual(matching, [])
  assert.deepEqual(otherNode, [
    'Node 24.21.0 runs here, but .node-version pins 24.22.1.',
  ])
  assert.deepEqual(unknownPnpm, [
    'pnpm of an unknown version runs here, but extension/package.json pins 12.4.2.',
  ])
})

// Value: protects=the format check on the Bun CI installs (Cycle 0062 pt2 review: `bun fmt` ran on whatever Bun the PATH held, while the Format workflow pins one, so the gate and CI could format differently); fails_when=a Bun of another version, or no Bun at all, passes the toolchain check, or the sentence does not name both versions; why_new=Cycle 0062 pt2 OCR finding F2; seam=none; no_claim=how the running Bun version is read
test('a Bun that differs from .bun-version, or no Bun on the path, is named with the pinned version', () => {
  // Arrange
  const pins = { node: '24.22.1', pnpm: '12.4.2', bun: '1.4.4' }

  // Act
  const otherBun = pinMismatches(pins, {
    node: '24.22.1',
    pnpm: '12.4.2',
    bun: '1.4.3',
  })
  const missingBun = pinMismatches(pins, {
    node: '24.22.1',
    pnpm: '12.4.2',
    bun: undefined,
  })

  // Assert
  assert.deepEqual(otherBun, [
    'Bun 1.4.3 runs here, but .bun-version pins 1.4.4.',
  ])
  assert.deepEqual(missingBun, [
    'Bun of an unknown version runs here, but .bun-version pins 1.4.4.',
  ])
})

// Value: protects=the pins the gate compares with: .node-version and .bun-version as written, and the pnpm version of packageManager without its integrity suffix; fails_when=a trailing newline or the `+sha512…` suffix makes every run a mismatch, or the Bun pin is not read; why_new=Cycle 0058 retro, Cycle 0062 pt2 OCR finding F2; seam=a repository folder of the test; no_claim=a packageManager naming another tool
test('the pins are read from .node-version, .bun-version and from packageManager without its integrity suffix', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'codebook-gate-pins-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'extension'))
  await writeFile(join(root, '.node-version'), '24.22.1\n')
  await writeFile(join(root, '.bun-version'), '1.4.4\n')
  await writeFile(
    join(root, 'extension/package.json'),
    JSON.stringify({ packageManager: 'pnpm@12.4.2+sha512.08adc661' }),
  )

  // Act
  const pins = await readPins(root)

  // Assert
  assert.deepEqual(pins, { node: '24.22.1', pnpm: '12.4.2', bun: '1.4.4' })
})

// Value: protects=a refusal, not a crash, when a pin file is missing (a stripped checkout or worktree): readPins names the file, which the gate prints as its refusal with exit 2; fails_when=readPins rejects with Node's raw ENOENT text, so the gate fails with exit 1 and a stack instead of the documented refusal; why_new=Cycle 0062 pt2 native adversarial finding 5; seam=a repository folder of the test; no_claim=the exit code of the process (main is not exported; its catch prints this message)
test('a missing .bun-version is named, so the gate refuses instead of failing on a raw file error', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'codebook-gate-pins-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'extension'))
  await writeFile(join(root, '.node-version'), '24.22.1\n')
  await writeFile(
    join(root, 'extension/package.json'),
    JSON.stringify({ packageManager: 'pnpm@12.4.2+sha512.08adc661' }),
  )

  // Act
  const reading = readPins(root)

  // Assert
  await assert.rejects(reading, {
    message: '.bun-version cannot be read (ENOENT).',
  })
})

// Value: protects=the pnpm pin never passing as a match when it cannot be read: a packageManager without a pnpm version, or a manifest that is no JSON, is named, so the gate refuses instead of comparing an undefined pin with an unreadable running pnpm; fails_when=readPins returns pnpm undefined (undefined === undefined passes) or rejects with a raw SyntaxError; why_new=Cycle 0062 pt2 native adversarial round 2; seam=a repository folder of the test; no_claim=the process exit code (main prints this message as its refusal)
test('a manifest without a pnpm version, or not JSON, is named, so an unreadable pnpm pin never passes as a match', async (context) => {
  // Arrange
  const withoutPnpm = await mkdtemp(join(tmpdir(), 'codebook-gate-pins-'))
  const notJson = await mkdtemp(join(tmpdir(), 'codebook-gate-pins-'))
  context.after(() => rm(withoutPnpm, { recursive: true, force: true }))
  context.after(() => rm(notJson, { recursive: true, force: true }))
  for (const root of [withoutPnpm, notJson]) {
    await mkdir(join(root, 'extension'))
    await writeFile(join(root, '.node-version'), '24.22.1\n')
    await writeFile(join(root, '.bun-version'), '1.4.4\n')
  }
  await writeFile(
    join(withoutPnpm, 'extension/package.json'),
    JSON.stringify({ name: 'codebook' }),
  )
  await writeFile(join(notJson, 'extension/package.json'), '{ not json')

  // Act: both rejections are caught as they happen, so neither is unhandled while the other is awaited.
  const [withoutPnpmError, notJsonError] = await Promise.all(
    [withoutPnpm, notJson].map((root) =>
      readPins(root).then(
        () => undefined,
        (error) => error,
      ),
    ),
  )

  // Assert
  assert.equal(
    withoutPnpmError?.message,
    'extension/package.json names no pnpm version in packageManager.',
  )
  assert.match(
    notJsonError?.message ?? '',
    /^extension\/package\.json cannot be read \(/,
  )
})

// Value: protects=what the gate runs and what each check waits for: CI proves the rest on the same files (workflowPins.test.mjs names the command of each check that left); fails_when=a check is dropped, added or reordered, the suite or the script tests start before the build, or the script tests share the checkout whose build the suite reads; no_claim=each script's own command
test('the gate runs the format check, the static complexity check and the build, and after the build the suite and, in a checkout of their own, the script tests', () => {
  // Arrange
  const expected = [
    { name: '01-format-check', script: 'format:check' },
    { name: '02-health-static', script: 'health:static' },
    { name: '03-build', script: 'build' },
    { name: '04-suite', suite: true, after: ['03-build'] },
    { name: '05-package-tests', scriptTests: true, after: ['03-build'] },
  ]

  // Act
  const checks = GATE_CHECKS

  // Assert
  assert.deepEqual(checks, expected)
})

/** One test file's result, as `readTestFileResults` answers it; a file with one passed test unless `result` says otherwise. @example resultOf({ file: 'page.test.js' }).hasPassed // => true */
function resultOf({ counts = {}, ...result } = {}) {
  return {
    file: 'amount.test.js',
    hasPassed: true,
    unsettled: undefined,
    counts: {
      tests: 1,
      passed: 1,
      failed: 0,
      cancelled: 0,
      skipped: 0,
      todo: 0,
      ...counts,
    },
    ...result,
  }
}

// Value: protects=a passed check says how many tests its files ran, all of them together; fails_when=the counts are those of one file or one run; no_claim=where the counts come from (gateProof.test.mjs)
test('test files that all passed pass their check, with the sum of their tests in its line', () => {
  // Arrange
  const first = resultOf({
    counts: { tests: 5, passed: 2, skipped: 2, todo: 1 },
  })
  const runs = [
    { code: 0, files: [first, resultOf({ file: 'page.test.js' })] },
    { code: 0, files: [resultOf({ file: 'package.test.js' })] },
  ]

  // Act
  const judged = judgeTestRuns('script tests', runs)

  // Assert
  assert.deepEqual(judged, {
    code: 0,
    notes: ['script tests: tests=7 pass=4 fail=0 cancelled=0 skipped=2 todo=1'],
    failed: [],
  })
})

for (const [situation, runs, code, notes] of [
  [
    'has a file that ran, beside one that did not',
    [
      {
        code: 1,
        files: [
          resultOf({ hasPassed: false }),
          resultOf({
            file: 'page.test.js',
            hasPassed: false,
            unsettled: 'did not run',
            counts: undefined,
          }),
        ],
      },
    ],
    3,
    ['suite not proven: page.test.js did not run.'],
  ],
  [
    'exited with 1 although each of its files passed',
    [{ code: 1, files: [resultOf()] }],
    3,
    ['suite not proven: the test runner exited with 1 against its events.'],
  ],
  [
    'exited with 0 although a file of it failed',
    [{ code: 0, files: [resultOf({ hasPassed: false })] }],
    3,
    ['suite not proven: the test runner exited with 0 against its events.'],
  ],
  [
    'skipped every test',
    [{ code: 0, files: [resultOf({ counts: { passed: 0, skipped: 1 } })] }],
    3,
    ['suite not proven: every test was skipped.'],
  ],
  [
    'was cut off for its silence, after another run with a failed file',
    [
      { code: 1, files: [resultOf({ hasPassed: false })] },
      { code: 124, files: [resultOf()] },
    ],
    124,
    [],
  ],
])
  // Value: protects=whatever the runner's events leave open fails the check, without a second look, and the summary says why; fails_when=such a run passes, or hands a file to the second look, whose pass would then hide the rest; no_claim=how the events come about (gateProof.test.mjs)
  test(`a run of the test runner that ${situation} fails its check, and no file gets a second look`, () => {
    // Act
    const judged = judgeTestRuns('suite', runs)

    // Assert
    assert.deepEqual(judged, { code, notes, failed: [] })
  })

// Value: protects=the second look gets each failed file of every run, and no other; fails_when=the files of one run are left out, so its failure passes with the others; no_claim=the second look itself (runFailedFilesAlone.test.mjs)
test('the failed files of all runs of a check are handed on for a second look', () => {
  // Arrange
  const slot = resultOf({ file: 'slot.test.mjs', hasPassed: false })
  const packed = resultOf({ file: 'package.test.mjs', hasPassed: false })
  const runs = [
    { code: 1, files: [resultOf(), slot] },
    { code: 1, files: [packed] },
  ]

  // Act
  const judged = judgeTestRuns('script tests', runs)

  // Assert
  assert.deepEqual(judged, { code: 1, notes: [], failed: [slot, packed] })
})

/**
 * Starts {@link runGate} on checks that end only when the test says so, so that a test sees which checks run beside each other.
 * @param checks - The checks, as in `GATE_CHECKS`.
 * @returns `{ clock, started, lines, whenStarted, end, verdict }`: the gate's clock, which stands until the test moves its `ms`, the names of the started checks in order, the printed lines, a promise for one check's start, the function that ends one check with a code and, if its tests failed, their second look, and the promise of the gate's answer.
 * @example
 * const gate = startHeldGate([{ name: '03-build' }])
 * await gate.whenStarted('03-build')
 * gate.end('03-build', 0)
 * await gate.verdict // => { passed: true, … }
 */
function startHeldGate(checks) {
  const clock = { ms: 0 }
  const started = []
  const lines = []
  const starts = new Map(
    checks.map(({ name }) => [name, Promise.withResolvers()]),
  )
  const ends = new Map(
    checks.map(({ name }) => [name, Promise.withResolvers()]),
  )
  const verdict = runGate({
    checks,
    out: '/gate-out',
    readHead: async () => 'abc',
    now: () => clock.ms,
    listChanges: async () => [],
    runCheck: async (check) => {
      started.push(check.name)
      starts.get(check.name).resolve()
      return ends.get(check.name).promise
    },
    print: (line) => lines.push(line),
  })
  return {
    clock,
    started,
    lines,
    whenStarted: (name) => starts.get(name).promise,
    end: (name, code, lookAgain) => ends.get(name).resolve({ code, lookAgain }),
    verdict,
  }
}

/** The checks of {@link startHeldGate}'s tests: one that needs nothing, and a suite and script tests that need a build. */
const HELD_CHECKS = [
  { name: '01-format-check' },
  { name: '03-build' },
  { name: '04-suite', suite: true, after: ['03-build'] },
  { name: '05-package-tests', after: ['03-build'] },
]

// Value: protects=the time of the gate: the suite and the script tests run beside each other, both wait for the build, and the lines show it by their start and end; fails_when=the checks run one after another again, or one of the two reads a build that is not finished; no_claim=how long the real checks take
test('checks without a prerequisite start with the gate, and the suite and the script tests start together when the build has passed', async () => {
  // Arrange
  const gate = startHeldGate(HELD_CHECKS)

  // Act
  await gate.whenStarted('01-format-check')
  await gate.whenStarted('03-build')
  const startedBeforeTheBuildEnded = [...gate.started]
  gate.end('01-format-check', 0)
  gate.clock.ms = 27_000
  gate.end('03-build', 0)
  await gate.whenStarted('04-suite')
  await gate.whenStarted('05-package-tests')
  gate.clock.ms = 450_000
  gate.end('04-suite', 0)
  gate.end('05-package-tests', 0)
  const { passed, summary } = await gate.verdict

  // Assert
  assert.deepEqual(startedBeforeTheBuildEnded, ['01-format-check', '03-build'])
  assert.equal(passed, true)
  assert.deepEqual(summary.slice(2), [
    '03-build exit=0 seconds=27 start=0 end=27',
    '04-suite exit=0 seconds=423 start=27 end=450',
    '05-package-tests exit=0 seconds=423 start=27 end=450',
    'all checks seconds=450',
    'GATE: pass on abc',
  ])
})

// Value: protects=whoever reads summary.txt finds the checks in the order of the list, whatever ended first; fails_when=the summary holds the lines as they were printed; no_claim=the file itself (main writes these lines)
test('the lines are printed as the checks end, and the summary holds them in the order of the checks', async () => {
  // Arrange
  const gate = startHeldGate([{ name: '01-slow' }, { name: '02-quick' }])

  // Act
  await gate.whenStarted('02-quick')
  gate.end('02-quick', 0)
  await gate.whenStarted('01-slow')
  gate.end('01-slow', 0)
  const { summary } = await gate.verdict

  // Assert
  assert.deepEqual(gate.lines.slice(1, 3), [
    '02-quick exit=0 seconds=0 start=0 end=0',
    '01-slow exit=0 seconds=0 start=0 end=0',
  ])
  assert.deepEqual(summary, [
    'Checkout: clean',
    '01-slow exit=0 seconds=0 start=0 end=0',
    '02-quick exit=0 seconds=0 start=0 end=0',
    'all checks seconds=0',
    'GATE: pass on abc',
  ])
})

// Value: protects=a failed build is told apart from failed tests, and the checks that need none keep their result; fails_when=the suite or the script tests run on a build that failed, their missing run counts as a pass, or the format check is stopped; no_claim=none beyond protects
test('a failed build leaves the suite and the script tests unstarted with exit 125, and the other checks still end', async () => {
  // Arrange
  const gate = startHeldGate(HELD_CHECKS)
  // A check that started all the same would end at once, and be seen, instead of holding the gate.
  gate.end('04-suite', 0)
  gate.end('05-package-tests', 0)

  // Act
  gate.end('03-build', 2)
  await gate.whenStarted('01-format-check')
  gate.end('01-format-check', 0)
  const { passed, summary } = await gate.verdict

  // Assert
  assert.equal(passed, false)
  assert.deepEqual(gate.started, ['01-format-check', '03-build'])
  assert.deepEqual(summary, [
    'Checkout: clean',
    '01-format-check exit=0 seconds=0 start=0 end=0',
    '03-build exit=2 seconds=0 start=0 end=0',
    '04-suite not started: 03-build did not pass.',
    '04-suite exit=125 seconds=0 start=0 end=0',
    '05-package-tests not started: 03-build did not pass.',
    '05-package-tests exit=125 seconds=0 start=0 end=0',
    'all checks seconds=0',
    'GATE: fail (03-build, 04-suite, 05-package-tests) on abc',
  ])
})

// Value: protects=one check that cannot even start (a full disk, a folder that cannot be removed) fails with its reason, and the others keep their result; fails_when=the whole gate ends with a stack and no summary, or the check counts as passed; no_claim=which errors a real check meets
test('a check that throws fails with its reason, and the other checks still end', async () => {
  // Arrange
  const lines = []

  // Act
  const verdict = await runGate({
    checks: [{ name: '01-broken' }, { name: '02-fine' }],
    out: '/gate-out',
    readHead: async () => 'abc',
    now: () => 0,
    listChanges: async () => [],
    runCheck: async (check) => {
      if (check.name === '01-broken') throw new Error('no space left')
      return { code: 0 }
    },
    print: (line) => lines.push(line),
  })

  // Assert
  assert.equal(verdict.passed, false)
  assert.deepEqual(verdict.summary.slice(1, 4), [
    '01-broken could not run: no space left',
    '01-broken exit=1 seconds=0 start=0 end=0',
    '02-fine exit=0 seconds=0 start=0 end=0',
  ])
})

// Value: protects=tests that fail only because the machine is busy cost no second gate: their files are tried again when nothing else runs, one check after the other, and a pass there passes the gate and is written down; fails_when=a second look starts beside another check or beside another look, its pass does not reach the verdict, or the summary does not name the file; no_claim=which files pass alone (runFailedFilesAlone.test.mjs)
test('failed tests of the suite and of the scripts are looked at again when every check has ended, one check after the other, and pass the gate by it', async () => {
  // Arrange
  const gate = startHeldGate(HELD_CHECKS)
  const events = []
  let linesAtTheFirstLook
  const lookAgainAt = (file) => async () => {
    linesAtTheFirstLook ??= [...gate.lines]
    events.push(`${file} starts`)
    // The other look would come in between if both ran at once.
    await Promise.resolve()
    events.push(`${file} ends`)
    return { passed: true, notes: [`passed alone: ${file}`] }
  }

  // Act
  gate.end('01-format-check', 0)
  gate.end('05-package-tests', 1, lookAgainAt('slot.test.mjs'))
  await gate.whenStarted('03-build')
  gate.end('03-build', 0)
  await gate.whenStarted('04-suite')
  gate.end('04-suite', 1, lookAgainAt('amount.test.ts'))
  const { passed, summary } = await gate.verdict

  // Assert
  assert.equal(passed, true)
  // Both first runs had ended, in whichever order, before anything ran alone.
  assert.deepEqual(
    linesAtTheFirstLook
      .filter((line) => line.includes('has failed tests'))
      .toSorted(),
    [
      '04-suite has failed tests; their files run once more, alone, when the other checks have ended.',
      '05-package-tests has failed tests; their files run once more, alone, when the other checks have ended.',
    ],
  )
  assert.deepEqual(events, [
    'amount.test.ts starts',
    'amount.test.ts ends',
    'slot.test.mjs starts',
    'slot.test.mjs ends',
  ])
  assert.deepEqual(summary.slice(2), [
    '03-build exit=0 seconds=0 start=0 end=0',
    '04-suite passed alone: amount.test.ts',
    '04-suite exit=0 seconds=0 start=0 end=0',
    '05-package-tests passed alone: slot.test.mjs',
    '05-package-tests exit=0 seconds=0 start=0 end=0',
    'all checks seconds=0',
    'GATE: pass on abc',
  ])
})

for (const [situation, lookAgain, line] of [
  [
    'finds a file that fails alone too',
    async () => ({
      passed: false,
      notes: ['failed alone too: amount.test.ts'],
    }),
    '04-suite failed alone too: amount.test.ts',
  ],
  [
    'cannot be made',
    async () => {
      throw new Error('its log cannot be written')
    },
    '04-suite no second look: its log cannot be written.',
  ],
])
  // Value: protects=a real failure stays one: the first run's exit code stands, and the summary says what the second look found; fails_when=a second look passes its check whatever it found, or one that breaks ends the gate without a summary; no_claim=none beyond protects
  test(`a second look that ${situation} fails the gate`, async () => {
    // Arrange
    const gate = startHeldGate(HELD_CHECKS)

    // Act
    gate.end('01-format-check', 0)
    gate.end('03-build', 0)
    gate.end('04-suite', 1, lookAgain)
    gate.end('05-package-tests', 0)
    const { passed, summary } = await gate.verdict

    // Assert
    assert.equal(passed, false)
    assert.deepEqual(summary.slice(3, 5), [
      line,
      '04-suite exit=1 seconds=0 start=0 end=0',
    ])
    assert.equal(summary.at(-1), 'GATE: fail (04-suite) on abc')
  })

// protects=every package script the gate names exists, so a renamed script fails here and not after the gate's first minutes; fails_when=a script of GATE_CHECKS is missing from package.json; no_claim=what the scripts do
test('every package script the gate runs stands in the manifest', async () => {
  // Arrange
  const manifest = JSON.parse(
    await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
  )

  // Act
  const missingScripts = GATE_CHECKS.flatMap(({ script }) =>
    script === undefined ? [] : [script],
  ).filter((script) => typeof manifest.scripts[script] !== 'string')

  // Assert
  assert.deepEqual(missingScripts, [])
})

// Value: protects=the gate refusing, before any check, a Bun other than .bun-version's on the path the checks use, or none at all (the format check runs bun fmt); fails_when=main stops asking the path's Bun for its version, or a mismatch or a missing Bun no longer refuses with exit 2; why_new=Cycle 0062 pt2 OCR finding F2 (pinMismatches alone does not prove the wiring); seam=none; no_claim=the Node and pnpm parts of the refusal (tested above)
test(
  'the gate refuses with exit 2 a Bun of another version on the path, or none, before any check runs',
  // POSIX only: the stand-in Bun is a shell script, which Windows cannot start as `bun`.
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange: the gate puts its own Node's folder first on the checks' path, so it runs from a copy of this Node in a folder
    // of its own, where a real Bun installed beside Node (Homebrew, a version manager) cannot answer for the fake one.
    const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))
    const pins = await readPins(repositoryRoot)
    const isolatedBin = await mkdtemp(join(tmpdir(), 'codebook-gate-bun-'))
    context.after(() => rm(isolatedBin, { recursive: true, force: true }))
    const isolatedNode = join(isolatedBin, 'node')
    await copyFile(process.execPath, isolatedNode)
    await chmod(isolatedNode, 0o755)
    const fakeBun = join(isolatedBin, 'bun')
    await writeFile(fakeBun, '#!/bin/sh\necho 1.4.3\n', { mode: 0o755 })
    const environment = {
      ...plainOutputEnvironment(process.env),
      PATH: isolatedBin,
      npm_config_user_agent: `pnpm/${pins.pnpm} node/v${process.versions.node}`,
    }

    // Act
    const otherBun = spawnSync(isolatedNode, [GATE_SCRIPT], {
      encoding: 'utf8',
      env: environment,
      timeout: 30_000,
    })
    await rm(fakeBun)
    const noBun = spawnSync(isolatedNode, [GATE_SCRIPT], {
      encoding: 'utf8',
      env: environment,
      timeout: 30_000,
    })

    // Assert
    assert.equal(otherBun.status, 2)
    assert.ok(
      otherBun.stderr.includes(
        `Bun 1.4.3 runs here, but .bun-version pins ${pins.bun}.`,
      ),
    )
    assert.equal(otherBun.stdout, '')
    assert.equal(noBun.status, 2)
    assert.ok(
      noBun.stderr.includes(
        `Bun of an unknown version runs here, but .bun-version pins ${pins.bun}.`,
      ),
    )
    assert.equal(noBun.stdout, '')
  },
)

// Value: protects=the command line's refusal before any check, with exit 2 and one sentence; fails_when=an unknown option is ignored and the checks start, or the refusal exits 0 or 1; why_new=Cycle 0058 retro; seam=the script started as a process; no_claim=the refusal of a dirty checkout or a toolchain mismatch (their own functions are tested above)
test('an unknown option is refused with exit 2 before any check runs', () => {
  // Arrange
  const environment = plainOutputEnvironment(process.env)

  // Act
  const result = spawnSync(
    process.execPath,
    [GATE_SCRIPT, '--no-such-option'],
    {
      encoding: 'utf8',
      env: environment,
      timeout: 30_000,
    },
  )

  // Assert
  assert.equal(result.status, 2)
  assert.match(result.stderr, /^Gate refused: /)
  assert.equal(result.stdout, '')
})

// Value: protects=one Node for the whole repository: vite-plus's `node` shim reads the nearest package's `engines.node` under extension/ instead of the root `.node-version` (Cycle 0058: 24.22.1 ran there while the root pinned 24.21.0), so extension/.node-version repeats the root pin; fails_when=one of the two files changes without the other; why_new=Cycle 0058 retro; seam=the repository's own files; no_claim=what a version manager reads
test('extension/.node-version pins the same Node as the root .node-version', async () => {
  // Arrange
  const repository = fileURLToPath(new URL('../../../', import.meta.url))

  // Act
  const [root, extension] = await Promise.all([
    readFile(join(repository, '.node-version'), 'utf8'),
    readFile(join(repository, 'extension/.node-version'), 'utf8'),
  ])

  // Assert
  assert.equal(extension, root)
})

// Value: protects=a gate that cannot hang: a check that prints nothing for the silence bound has its process tree ended and fails as exit 124, with a sentence in its log (local CodeRabbit CLI on the retro PR); fails_when=the gate waits for a silent check without end, or reports it as passed; why_new=the committed gate had no bound; seam=a real Node process that stays silent; no_claim=the 600 s default, and the end on a signal (endChildrenOnSignal's own tests)
test('a check silent past the bound is ended and fails with exit 124', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-gate-silence-'))
  context.after(() => rm(folder, { recursive: true, force: true }))
  const logPath = join(folder, 'silent.log')
  const startedAt = Date.now()

  // Act
  const code = await runCommand(
    {
      file: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 60_000)'],
      cwd: folder,
    },
    logPath,
    300,
  )

  // Assert
  assert.equal(code, 124)
  assert.match(
    await readFile(logPath, 'utf8'),
    /Gate: no output for 0\.3 s; the check's process tree was ended\./,
  )
  // gstack-timing-ok: the bound is 0.3 s and the process would run 60 s; 20 s only says the gate did not wait for it.
  assert.ok(Date.now() - startedAt < 20_000)
})

// Value: protects=the silence option's refusal before any check; fails_when=a bound of 0, a negative or a non-number starts the checks; why_new=local CodeRabbit CLI on the retro PR (the option was added with the bound); seam=the script started as a process; no_claim=other options
test('a silence bound that is no whole number of seconds is refused with exit 2', () => {
  // Arrange
  const environment = plainOutputEnvironment(process.env)

  // Act
  const result = spawnSync(
    process.execPath,
    [GATE_SCRIPT, '--silence-seconds', '0'],
    { encoding: 'utf8', env: environment, timeout: 30_000 },
  )

  // Assert
  assert.equal(result.status, 2)
  assert.match(result.stderr, /--silence-seconds takes a whole number/)
})

// Value: protects=the end of a check whose log cannot be written (a full disk): its process is ended and the error names the log, so that the gate fails the check and cleans up as after any failure; fails_when=the error ends the gate at once, with the check's process still running, or the check passes without a log; no_claim=an error in the middle of the log (a folder in its place fails at the start, by the same event)
test('a check whose log cannot be written is ended and fails with the reason', async (context) => {
  // Arrange: a folder stands in the place of the log.
  const folder = await mkdtemp(join(tmpdir(), 'codebook-gate-log-'))
  const pidFile = join(folder, 'pid')
  removeAfterProcessEnds(context, folder)
  endProcessesAfter(context, () => readNotedPids(pidFile), killProcessIds)
  const logPath = join(folder, 'check.log')
  await mkdir(logPath)

  // Act
  const running = runCommand(
    {
      file: process.execPath,
      args: [
        '-e',
        `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => console.log('x'.repeat(100_000)), 10)`,
      ],
      cwd: folder,
    },
    logPath,
    60_000,
  )

  // Assert
  await assert.rejects(running, {
    message: `${logPath} cannot be written: EISDIR: illegal operation on a directory, open '${logPath}'`,
  })
  assert.deepEqual((await readNotedPids(pidFile)).filter(processRuns), [])
})
