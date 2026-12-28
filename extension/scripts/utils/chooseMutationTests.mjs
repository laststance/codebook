/** Test helpers that start a browser, a debugger, a compiler or a server of a project; a test that reaches one is not run against changes. The reason is what the run prints. */
export const HEAVY_TEST_HELPERS = {
  'src/tests/utils/realChromePage.ts': 'starts Google Chrome',
  'src/tests/utils/realHeadlessPage.ts': 'starts Google Chrome',
  'src/tests/utils/bashUnderDebugger.ts': 'starts the Bash debugger',
  'src/tests/utils/bashScriptHarness.ts': 'starts the Bash debugger',
  'src/tests/utils/phpAtStop.ts': 'starts PHP under its debugger',
  'src/tests/utils/phpWebServerUnderXdebug.ts': 'starts PHP under its debugger',
  'src/tests/utils/realPhp.ts': 'starts PHP',
  'src/tests/utils/phpShopProject.ts': 'starts PHP under its debugger',
  'src/tests/utils/cdpNodeServerDebugger.ts': 'debugs a Node server',
  'src/tests/utils/realRustc.ts': 'starts the Rust compiler',
  'src/tests/utils/startFixtureServer.ts': 'starts a server of a project',
  'src/tests/utils/pagesServedInChildProcess.ts':
    'starts a server of a project',
  'src/tests/utils/laravelServerHarness.ts': 'starts a server of a project',
  'src/tests/utils/laravelRealRun.ts': 'starts PHP and a server of a project',
}

/** Product modules that start a server or a debugged test run. A test that imports one itself, or through a helper of the tests, calls it (every such test did on 2026-12-26); product code that imports one starts nothing by being loaded. The reason is what the run prints. */
const STARTING_MODULES = [
  [/^src\/utils\/launch\w*Server\.ts$/, 'starts a server'],
  [/^src\/utils\/launchNodeTest\.ts$/, 'debugs a test run'],
]
/** The files of the tests: test files and their helpers. */
const TEST_SIDE = /^src\/tests\//

/** How many imports nearer a test counts that the pull request itself changes: it is likely written for the change, but one that reaches the file through half of the extension is not. */
const CHANGED_TEST_LEAD = 2

/** Tests that never run against changes for what they do themselves, by name. A package test replaces `dist`, which every other test process reads. */
const LEFT_OUT_TESTS = [
  [
    /^scripts\/tests\/(?:package|qaBuild|health|gate|pregate)/,
    'builds the extension',
  ],
  [/RealChrome\.test\.ts$/, 'starts Google Chrome'],
]

/** How many source files away from the test each source file is, following the imports from the test. @example distancesFrom('src/tests/a.test.ts', new Map([['src/tests/a.test.ts', ['src/a.ts']], ['src/a.ts', []]])) // => Map { 'src/tests/a.test.ts' => 0, 'src/a.ts' => 1 } */
function distancesFrom(test, imports) {
  const distances = new Map([[test, 0]])
  // A Map keeps the order of insertion and also visits what is added on the way, so this walks nearest first.
  for (const [file, distance] of distances)
    for (const next of imports.get(file) ?? [])
      if (!distances.has(next)) distances.set(next, distance + 1)
  return distances
}

/** Says what a test starts through the product, or nothing when it starts nothing. @example startedBy(distancesFrom('src/tests/a.test.ts', imports), imports) // => 'starts a server' for a test that imports `launchNodeServer.ts` */
function startedBy(distances, imports) {
  const ownImports = [...distances.keys()]
    .filter((file) => TEST_SIDE.test(file))
    .flatMap((file) => imports.get(file) ?? [])
  return STARTING_MODULES.find(([module]) =>
    ownImports.some((file) => module.test(file)),
  )?.[1]
}

/** Says why a test is not run against changes, or nothing when it is. @example reasonToLeaveOut('src/tests/a.test.ts', distances, imports, { recordedMs: 9000, slowestMs: 3000 }) // => 'takes 9 s' */
function reasonToLeaveOut(test, distances, imports, { recordedMs, slowestMs }) {
  const named = LEFT_OUT_TESTS.find(([name]) => name.test(test))
  if (named !== undefined) return named[1]
  for (const [helper, reason] of Object.entries(HEAVY_TEST_HELPERS))
    if (distances.has(helper)) return reason
  const started = startedBy(distances, imports)
  if (started !== undefined) return started
  return recordedMs > slowestMs
    ? `takes ${Math.round(recordedMs / 1000)} s`
    : undefined
}

/**
 * Chooses the tests that run against the changes of each source file: the nearest ones by import, within a limit of time.
 *
 * Why: a changed file near the root of the imports (`constants.ts`) is reached by over a thousand test files, whose one run without a change already takes longer than the whole job may. The tests that import a file directly are the ones that check it.
 * Called by `scripts/run-mutation.mjs` between the plan and the run.
 * @param options.changedFiles - The changed source files, most changes first.
 * @param options.tests - Every test file.
 * @param options.imports - The files each file imports, by path ({@link readImports}).
 * @param options.changedTests - The test files the pull request changes; they come first at every source file they reach.
 * @param options.recordedMs - Answers the recorded duration of a test file, or `undefined` for one without a record.
 * @param options.limits - `testsPerFile` for one source file, `slowestMs` for one test, `totalMs` for all, `unrecordedMs` as the estimate for a test without a record.
 * @returns `{ chosen, leftOut }`: the test files in the order they were chosen, and the reason by path for every reaching test that may never run here.
 * @example
 * chooseMutationTests({ changedFiles: ['src/a.ts'], tests: ['src/tests/a.test.ts'], imports: new Map([['src/tests/a.test.ts', ['src/a.ts']]]), changedTests: new Set(), recordedMs: () => 20, limits: { testsPerFile: 8, slowestMs: 3000, totalMs: 90000, unrecordedMs: 1000 } })
 * // => { chosen: ['src/tests/a.test.ts'], leftOut: Map {} }
 */
export function chooseMutationTests({
  changedFiles,
  tests,
  imports,
  changedTests,
  recordedMs,
  limits,
}) {
  const leftOut = new Map()
  const candidates = new Map(changedFiles.map((file) => [file, []]))
  for (const test of tests) {
    const distances = distancesFrom(test, imports)
    const reached = changedFiles.filter((file) => distances.has(file))
    if (reached.length === 0) continue
    const recorded = recordedMs(test)
    const reason = reasonToLeaveOut(test, distances, imports, {
      recordedMs: recorded ?? 0,
      slowestMs: limits.slowestMs,
    })
    if (reason !== undefined) {
      leftOut.set(test, reason)
      continue
    }
    for (const file of reached)
      candidates.get(file).push({
        test,
        distance:
          distances.get(file) -
          (changedTests.has(test) ? CHANGED_TEST_LEAD : 0),
        ms: recorded ?? limits.unrecordedMs,
      })
  }
  const queues = [...candidates.values()].map((list) =>
    list
      .toSorted(
        (left, right) =>
          left.distance - right.distance ||
          left.ms - right.ms ||
          (left.test < right.test ? -1 : 1),
      )
      .slice(0, limits.testsPerFile),
  )
  const chosen = new Set()
  let totalMs = 0
  // One test for each file in turn, so a full budget still leaves every changed file its nearest tests.
  for (let turn = 0; turn < limits.testsPerFile; turn += 1)
    for (const queue of queues) {
      const candidate = queue[turn]
      if (candidate === undefined || chosen.has(candidate.test)) continue
      if (totalMs + candidate.ms > limits.totalMs) continue
      chosen.add(candidate.test)
      totalMs += candidate.ms
    }
  return { chosen: [...chosen], leftOut }
}
