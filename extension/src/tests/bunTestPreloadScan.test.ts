import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { nodeTestBunHelp } from '../nodeTestBunHelp'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  bunTestHoldGlobalName,
  bunTestHoldReachedExpression,
  bunTestHoldReleaseExpression,
  bunTestWindowExpression,
} from '../runtimeSupport/bunTestHold'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { launchNodeTest } from '../utils/launchNodeTest'
import { planBunTestExecution } from '../utils/planBunTestExecution'
import { prepareBunTestLaunch } from '../utils/prepareBunTestLaunch'
import { verifyBunTestResult } from '../utils/verifyBunTestResult'

import { removeTestFolder } from './utils/removeTestFolder'

/** How long one real Bun case may take before the test fails, a slow runner's cold Bun start included. */
const BUN_CASE_TIMEOUT_MS = 60_000
/** How long a wait on the real Bun (its inspector announcement, the hold, its exit) may take. */
const BUN_STEP_TIMEOUT_MS = 20_000

/** The library every fixture test calls: each call pauses at its `debugger` statement with the caller's `origin`, which names the work that called it. */
const LIBRARY_TEXT = [
  'export function touch(origin: string): number {',
  '  debugger',
  '  return origin.length',
  '}',
  '',
].join('\n')

/** The lines every fixture test file starts with: Bun's test API, the library, and a promise the work outside the test settles once it called the library, which the test awaits. */
const FIXTURE_HEAD = [
  "import { beforeAll, expect, test } from 'bun:test'",
  "import { touch } from '../src/lib'",
  '',
  'let outsideWorkRan: () => void = () => undefined',
  'const outsideWorkDone = new Promise<void>((resolve) => {',
  '  outsideWorkRan = resolve',
  '})',
  "const citedTestRuns = (): boolean => Reflect.get(globalThis, 'citedTestRuns') === true",
  'void beforeAll',
  '',
]

/** A fixture test file whose one test calls the library once, where the window and the bootstrap's reason are read. */
const CITED_TEST_ONLY_TEXT = [
  ...FIXTURE_HEAD,
  "test('cited', () => {",
  "  expect(touch('cited test')).toBe(10)",
  '})',
  '',
].join('\n')

/** A fixture test file whose timer, set while the file loaded, calls the library while the cited test runs, before the test's own call. */
const LOAD_TIME_TIMER_TEST_TEXT = [
  ...FIXTURE_HEAD,
  'const poll = setInterval(() => {',
  '  if (!citedTestRuns()) return',
  '  clearInterval(poll)',
  "  touch('load-time timer')",
  '  outsideWorkRan()',
  '}, 5)',
  '',
  "test('cited', async () => {",
  "  Reflect.set(globalThis, 'citedTestRuns', true)",
  '  await outsideWorkDone',
  "  expect(touch('cited test')).toBe(10)",
  '})',
  '',
].join('\n')

/** The `package.json` every fixture holds unless its case names its own. */
const FIXTURE_PACKAGE_TEXT =
  '{ "name": "bun-preload-scan-fixture", "private": true }\n'

/** Why the bootstrap keeps no window beside a module that names `jest` while one names `Bun` or the `bun` module. */
const NAMES_BUN_JEST = "a module loaded before the bootstrap names Bun's jest"
/** Why the bootstrap keeps no window beside a module that names `bun:test`. */
const NAMES_BUN_TEST = 'a module loaded before the bootstrap names bun:test'
/** Why the bootstrap keeps no window beside a module, or a registry, that cannot be read. */
const CANNOT_BE_READ = 'a module loaded before the bootstrap cannot be read'

/** The window a pause of the cited test's own work reads: the test runs, and it is the first test Bun entered. */
const INSIDE_CITED_TEST = { insideTest: true, testsEntered: 1 }
/** The window a pause reads in work scheduled outside the cited test that runs while the test runs. */
const OUTSIDE_CITED_TEST = { insideTest: false, testsEntered: 1 }

/** A pause the fixture's library made: who called it, the cited test's window as the run reads it there, and why the bootstrap keeps no window (the hold's `testWindowAbsence`, `null` while it keeps one). */
type ObservedPause = {
  origin: unknown
  window: unknown
  absence: unknown
}

/** What a case's fixture holds besides its test file and the library. */
type PreloadCase = {
  /** The text of the test preload that the fixture's `bunfig.toml` names, which Bun loads before the test bootstrap. */
  preload: string
  /** More files of the fixture, by their path from its root: a module or a data file that the preload loads, or the fixture's own `package.json`. */
  files?: Record<string, string | Uint8Array>
  /** What the fixture's `bunfig.toml` holds after its test preload (a `[loader]` table, for example). */
  bunfigTail?: string
}

/**
 * Runs one fixture test file under a real `bun test` launched as the run launches it (the test bootstrap, its hold and its window), beside a `bunfig.toml` test preload, and reads at each pause of the library who called it, the cited test's window through the expression the run uses, and the bootstrap's reason for keeping none.
 * The hold is released once it is reached; a Bun that ends before (its preload failed, for example) is read as it ended.
 * @param t - The test; its end removes the folders and ends Bun.
 * @param testText - The fixture's test file, one test titled `cited`.
 * @param preloadCase - The preload and what else the fixture holds ({@link PreloadCase}).
 * @returns Bun's exit and output, the verdict of Bun's report as the run reads it (or the refusal's words), the pauses in order, and what failed while a pause was read.
 */
async function pausesBesidePreload(
  t: TestContext,
  testText: string,
  { preload, files = {}, bunfigTail = '' }: PreloadCase,
) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-preload-scan-')),
  )
  t.after(() => removeTestFolder(root))
  await mkdir(join(root, 'src'))
  await mkdir(join(root, 'test'))
  await writeFile(join(root, 'package.json'), FIXTURE_PACKAGE_TEXT)
  await writeFile(
    join(root, 'bunfig.toml'),
    `[test]\npreload = ["./preload.ts"]\n${bunfigTail}`,
  )
  await writeFile(join(root, 'preload.ts'), preload)
  for (const [path, content] of Object.entries(files))
    await writeFile(join(root, path), content)
  await writeFile(join(root, 'src', 'lib.ts'), LIBRARY_TEXT)
  await writeFile(join(root, 'test', 'cited.test.ts'), testText)
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'scan', revision: 1, nodeId: 'scan', anchorIndex: 0 },
    testFile: 'test/cited.test.ts',
    testHash: sha256(testText),
    testTitles: ['cited'],
    source: {
      path: 'src/lib.ts',
      hash: sha256(LIBRARY_TEXT),
      line: 3,
      column: 3,
    },
    inspections: [{ path: 'origin', mode: 'value', required: true }],
  }
  const plan = await planBunTestExecution({
    root,
    testFile: join(root, configuration.testFile),
  })
  const launch = await prepareBunTestLaunch(root, configuration, plan)
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  let inspector: Cdp | undefined
  t.after(async () => {
    inspector?.close()
    await owned.close().catch(() => undefined)
    await removeTestFolder(launch.report.directory)
  })
  const endpoint = await owned.inspectorEndpoint(
    AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
  )
  const connected = await Cdp.connect(endpoint, () => undefined)
  inspector = connected
  /** Evaluates one expression in the test process, as the run reads the hold and the window. */
  const evaluate = async (expression: string): Promise<unknown> =>
    (
      await connected.request('Runtime.evaluate', {
        expression,
        returnByValue: true,
      })
    ).result.value
  const pauses: ObservedPause[] = []
  /** Reads why the bootstrap keeps no window, as the hold records it. */
  const absenceExpression = `globalThis[${JSON.stringify(bunTestHoldGlobalName(launch.holdToken))}]?.testWindowAbsence ?? null`
  /** What failed while a pause was read, named in the assertions instead of rejecting unhandled. */
  const failures: string[] = []
  connected.on('Debugger.paused', (event) => {
    const [frame] = event.callFrames
    if (!frame) return
    void (async () => {
      try {
        const origin = await connected.request('Debugger.evaluateOnCallFrame', {
          callFrameId: frame.callFrameId,
          expression: 'origin',
          returnByValue: true,
        })
        pauses.push({
          origin: origin.result.value,
          window: await evaluate(bunTestWindowExpression(launch.holdToken)),
          absence: await evaluate(absenceExpression),
        })
      } catch (error) {
        failures.push(`reading a pause: ${String(error)}`)
      } finally {
        // The pause runs on whatever its reads gave, so a failed read never holds the test until its timeout. Resumed from its last pause, Bun can exit before its inspector answers the resume; the result wait decides.
        await connected.request('Debugger.resume', {}).catch(() => undefined)
      }
    })()
  })
  await connected.request('Debugger.enable', {})
  await connected.request('Runtime.runIfWaitingForDebugger', undefined)
  // A Bun whose preload failed ends without a hold, so its end ends the wait too, and its exit is what the case reads.
  await waitUntil(
    async () =>
      (await owned.waitForExit(0)) !== undefined ||
      (await evaluate(bunTestHoldReachedExpression(launch.holdToken)).catch(
        () => false,
      )) === true,
    'the Bun test hold, or the end of Bun',
    BUN_STEP_TIMEOUT_MS,
  )
  // Once released, Bun can exit before its inspector answers the release; the result wait decides.
  evaluate(bunTestHoldReleaseExpression(launch.holdToken)).catch(
    () => undefined,
  )
  const result = await owned.result(AbortSignal.timeout(BUN_STEP_TIMEOUT_MS))
  const verdict = await verifyBunTestResult({
    reportFile: launch.report.file,
    workingFolder: launch.workingFolder,
    testFile: launch.testFile,
    citedFile: configuration.testFile,
    testTitles: launch.testTitles,
    output: result.output,
    workingFolderHasBunfig: true,
  }).catch((error: unknown) => `refused: ${String(error)}`)
  return { result, verdict, pauses, failures }
}

/**
 * Gives the README's section on Bun's test runner, from its heading to the next heading of the same level.
 * @param readme - The packaged README's text.
 * @returns The section's text, or an empty string when the heading is missing.
 */
function bunTestSectionOf(readme: string): string {
  const start = readme.indexOf("#### Tests on Bun's test runner (MCP API 1.47)")
  if (start < 0) return ''
  const end = readme.indexOf('\n#### ', start + 1)
  return readme.slice(start, end < 0 ? undefined : end)
}

// Value: protects=S1 (/gstack-ship pass 3, Codex structured review) on a real bun test: a bunfig.toml test preload that takes Bun's jest under another name (const { jest: getTestApi } = Bun) and keeps afterAll from it leaves no window, and the hold says why: after the file's afterEach hook fails, a pause in the afterAll hook registered through that kept function reads no window, and neither does the cited test's; fails_when=the scan looks only for the text Bun.jest, so the window stays, the hook registered through Bun's own afterAll has no guard, and its pause reads inside the cited test ({ insideTest: true, testsEntered: 1 }, 387d9270), citable as the test's at a Save; why_new=no case took Bun's jest under another name; seam=none; no_claim=what the run does with a pause that reads no window (ownedNodeTestRunBun.test.ts), and a name of jest that the preload computes
test(
  'a bunfig.toml preload that keeps afterAll from Bun’s jest under another name leaves no window, also in that hook after a failed afterEach',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { afterEach } from 'bun:test'",
      ...FIXTURE_HEAD,
      "const afterAllKept: (hook: () => void) => void = Reflect.get(globalThis, 'afterAllKept')",
      'afterEach(() => {',
      "  throw new Error('the hook fails')",
      '})',
      'afterAllKept(() => {',
      "  touch('kept afterAll')",
      '})',
      "test('cited', () => {",
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload: [
          'const { jest: getTestApi } = Bun',
          "Reflect.set(globalThis, 'afterAllKept', getTestApi(import.meta.path).afterAll)",
          '',
        ].join('\n'),
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 1, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      {
        origin: 'cited test',
        window: { absence: NAMES_BUN_JEST },
        absence: NAMES_BUN_JEST,
      },
      {
        origin: 'kept afterAll',
        window: { absence: NAMES_BUN_JEST },
        absence: NAMES_BUN_JEST,
      },
    ])
  },
)

// Value: protects=S1 (/gstack-ship pass 3, Codex outside voice) on a real bun test: a bunfig.toml test preload that imports jest from the bun module and keeps onTestFinished from it leaves no window, so a cleanup without a done parameter that a timer of the test file registers through it while the cited test runs ends with the test, which passes (exit 0, Bun's report reads passed); fails_when=the window stays, the timer's callback runs in the marks' async context, and Bun 1.4.5 waits there for a done call that the cleanup never makes, so the learner's passing test times out only under Codebook (387d9270); why_new=no case took onTestFinished from the bun module's jest; seam=none; no_claim=a cleanup with a done parameter, which Bun waits for with or without Codebook
test(
  'a bunfig.toml preload that keeps onTestFinished from jest of the bun module leaves no window, and a cleanup a timer registers through it lets the test pass',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      "import { setDefaultTimeout } from 'bun:test'",
      ...FIXTURE_HEAD,
      '// A callback Bun waits for would otherwise hold the case for Codebook’s whole --timeout.',
      'setDefaultTimeout(5_000)',
      "const cleanUpLater: (cleanup: () => void) => void = Reflect.get(globalThis, 'cleanUpLater')",
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      '  cleanUpLater(() => undefined)',
      "  touch('load-time timer')",
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, verdict, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload: [
          "import { jest } from 'bun'",
          '',
          'const { onTestFinished } = jest(import.meta.path)',
          "Reflect.set(globalThis, 'cleanUpLater', (cleanup: () => void) => onTestFinished(cleanup))",
          '',
        ].join('\n'),
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, verdict, failures },
      { exitCode: 0, signal: null, verdict: 'passed', failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      {
        origin: 'load-time timer',
        window: { absence: NAMES_BUN_JEST },
        absence: NAMES_BUN_JEST,
      },
      {
        origin: 'cited test',
        window: { absence: NAMES_BUN_JEST },
        absence: NAMES_BUN_JEST,
      },
    ])
  },
)

/** The other spellings that take Bun's jest in a preload, each as the preload's text. */
const OTHER_JEST_SPELLINGS = [
  {
    spelling: 'destructuring without a rename',
    preload:
      "const { jest } = Bun\nReflect.set(globalThis, 'kept', jest(import.meta.path).afterAll)\n",
  },
  {
    spelling: 'a named import with as',
    preload:
      "import { jest as getTestApi } from 'bun'\n\nReflect.set(globalThis, 'kept', getTestApi(import.meta.path).afterAll)\n",
  },
  {
    spelling: 'a require of the bun module',
    preload:
      "Reflect.set(globalThis, 'kept', require('bun').jest(import.meta.path).afterAll)\n",
  },
  {
    spelling: 'a namespace import',
    preload:
      "import * as bunModule from 'bun'\n\nReflect.set(globalThis, 'kept', bunModule.jest(import.meta.path).afterAll)\n",
  },
] as const

// Value: protects=S1's other spellings (/gstack-ship pass 3) on a real bun test: a bunfig.toml test preload that keeps afterAll from Bun's jest through destructuring without a rename, a named import with as, require('bun').jest or a namespace import of bun leaves no window, and the hold says why, at the cited test's pause; fails_when=the scan misses that spelling, so the window stays (the cited test's pause reads inside, 387d9270) beside a preload that holds Bun's own afterAll; why_new=no case took Bun's jest in these spellings; seam=none; no_claim=a name of jest, of Bun or of the bun module that the preload computes
for (const { spelling, preload } of OTHER_JEST_SPELLINGS) {
  test(
    `a bunfig.toml preload that takes Bun’s jest through ${spelling} leaves no window`,
    { timeout: BUN_CASE_TIMEOUT_MS },
    async (t) => {
      // Arrange
      const testText = CITED_TEST_ONLY_TEXT

      // Act
      const { result, pauses, failures } = await pausesBesidePreload(
        t,
        testText,
        { preload },
      )

      // Assert
      assert.deepEqual(
        { exitCode: result.exitCode, signal: result.signal, failures },
        { exitCode: 0, signal: null, failures: [] },
        result.output,
      )
      assert.deepEqual(pauses, [
        {
          origin: 'cited test',
          window: { absence: NAMES_BUN_JEST },
          absence: NAMES_BUN_JEST,
        },
      ])
    },
  )
}

// Value: protects=S1 across modules (/gstack-ship pass 3) on a real bun test: a module that a bunfig.toml test preload loads hands Bun on under another name, and another module takes onTestFinished from that name's jest, so no single module names both, yet the bootstrap keeps no window, and the hold says why; fails_when=the scan reads jest and Bun only within one module, so the window stays beside a preload that holds Bun's own onTestFinished (387d9270 reads inside the cited test); why_new=no case split Bun and its jest across modules; seam=none; no_claim=a Bun that a module reaches under a computed name
test(
  'a preload whose modules hand Bun on under another name and take its jest there leaves no window',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = CITED_TEST_ONLY_TEXT

    // Act
    const { result, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload:
          "import { cleanUpLater } from './cleanup'\n\nReflect.set(globalThis, 'cleanUpLater', cleanUpLater)\n",
        files: {
          'runtime.ts': 'export const runtime = Bun\n',
          'cleanup.ts': [
            "import { runtime } from './runtime'",
            '',
            'const { onTestFinished } = runtime.jest(import.meta.path)',
            'export const cleanUpLater = (cleanup: () => void): void => {',
            '  onTestFinished(cleanup)',
            '}',
            '',
          ].join('\n'),
        },
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      {
        origin: 'cited test',
        window: { absence: NAMES_BUN_JEST },
        absence: NAMES_BUN_JEST,
      },
    ])
  },
)

// Value: protects=the window beside a preload that names jest without Bun (/gstack-ship pass 3, S1's rule kept narrow): a module that a bunfig.toml test preload loads names jest in a comment and a global check, as Testing Library's DOM helpers do, and no module names Bun or the bun module, so the window stays: a load-time timer's pause reads outside the cited test and the test's own inside; fails_when=the scan drops the window for the word jest alone, so a project whose setup names jest (a migration from Jest, Testing Library) loses its stops' attribution; why_new=S1 reads the word jest; seam=none; no_claim=a module that names Bun or the bun module too (the tests above)
test(
  'a preload whose module names jest but neither Bun nor the bun module keeps the window',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = LOAD_TIME_TIMER_TEST_TEXT

    // Act
    const { result, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload:
          "import { configureCleanup } from './cleanup-helpers'\n\nconfigureCleanup()\n",
        files: {
          'cleanup-helpers.ts': [
            '// Cleans up after each test as jest does.',
            'export const configureCleanup = (): void => {',
            "  Reflect.set(globalThis, 'hasJestGlobal', typeof Reflect.get(globalThis, 'jest') !== 'undefined')",
            '}',
            '',
          ].join('\n'),
        },
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      { origin: 'load-time timer', window: OUTSIDE_CITED_TEST, absence: null },
      { origin: 'cited test', window: INSIDE_CITED_TEST, absence: null },
    ])
  },
)

// Value: protects=the window beside happy-dom on a real bun test (/gstack-ship pass 3, the brief's happy-dom rule, probed with happy-dom 21.0.4, which imports ws): a bunfig.toml test preload that loads ws gets Bun's own ws, which Bun's module registry lists by the bare name ws with no file, and the window stays: a load-time timer's pause reads outside the cited test and the test's own inside; fails_when=the scan reads that bare name as a file it cannot read and drops the window, as 387d9270 does beside every happy-dom preload (reason 'names bun:test'); why_new=no case loaded one of Bun's own modules in a preload; seam=none; no_claim=happy-dom itself, which the extension does not depend on (its 497 registry modules were probed by hand)
test(
  'a bunfig.toml preload that loads Bun’s own ws, as happy-dom does, keeps the window',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = LOAD_TIME_TIMER_TEST_TEXT

    // Act
    const { result, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload:
          "import WebSocket from 'ws'\n\nReflect.set(globalThis, 'webSocketType', typeof WebSocket)\n",
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      { origin: 'load-time timer', window: OUTSIDE_CITED_TEST, absence: null },
      { origin: 'cited test', window: INSIDE_CITED_TEST, absence: null },
    ])
  },
)

/** A WebAssembly module with one custom section named `bun:test` whose bytes read `jest Bun`, which Bun loads as data. */
const WORDS_WASM = new Uint8Array([
  0x00,
  0x61,
  0x73,
  0x6d,
  0x01,
  0x00,
  0x00,
  0x00,
  0x00,
  0x11,
  0x08,
  ...new TextEncoder().encode('bun:test'),
  ...new TextEncoder().encode('jest Bun'),
])

// Value: protects=S2 (/gstack-ship pass 3, Codex outside voice and structured review) on a real bun test: a bunfig.toml test preload loads the package.json (a script named bun:test, a jest dependency, a description naming Bun) and a JSONC, a TOML, a YAML, a text and a WebAssembly file whose text names bun:test, jest and Bun; Bun loads them as data, which can run no code, so the window stays: a load-time timer's pause reads outside the cited test and the test's own inside; fails_when=the scan reads every module of the registry whole, data included, and drops the window for words in a data file (387d9270: no window, 'names bun:test'); why_new=no case loaded a data file in a preload; seam=none; no_claim=how long a large data file would have taken to read, and a native addon or SQLite file (left out by the same extension rule, not loaded here)
test(
  'a bunfig.toml preload that loads data files naming bun:test, jest and Bun keeps the window',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = [
      ...FIXTURE_HEAD,
      'const poll = setInterval(() => {',
      '  if (!citedTestRuns()) return',
      '  clearInterval(poll)',
      "  touch('load-time timer')",
      '  outsideWorkRan()',
      '}, 5)',
      '',
      "test('cited', async () => {",
      "  expect(Reflect.get(globalThis, 'loadedData')).toBe('bun-preload-scan-fixture bun:test bun:test bun:test 23 string')",
      "  Reflect.set(globalThis, 'citedTestRuns', true)",
      '  await outsideWorkDone',
      "  expect(touch('cited test')).toBe(10)",
      '})',
      '',
    ].join('\n')

    // Act
    const { result, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload: [
          "import manifest from './package.json'",
          "import jsoncSettings from './settings.jsonc'",
          "import tomlSettings from './settings.toml'",
          "import yamlSettings from './settings.yaml'",
          "import notes from './notes.txt'",
          "import wordsModule from './words.wasm'",
          '',
          "Reflect.set(globalThis, 'loadedData', [manifest.name, jsoncSettings.runner, tomlSettings.runner, yamlSettings.runner, notes.length, typeof wordsModule].join(' '))",
          '',
        ].join('\n'),
        files: {
          'package.json': `${JSON.stringify(
            {
              name: 'bun-preload-scan-fixture',
              private: true,
              description: 'Runs its tests on Bun',
              scripts: { 'bun:test': 'bun test' },
              devDependencies: { jest: '30.0.0' },
            },
            null,
            2,
          )}\n`,
          'settings.jsonc': '// jest and Bun\n{ "runner": "bun:test", }\n',
          'settings.toml': 'runner = "bun:test" # jest and Bun\n',
          'settings.yaml': 'runner: "bun:test" # jest and Bun\n',
          'notes.txt': 'bun:test, jest and Bun\n',
          'words.wasm': WORDS_WASM,
        },
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      { origin: 'load-time timer', window: OUTSIDE_CITED_TEST, absence: null },
      { origin: 'cited test', window: INSIDE_CITED_TEST, absence: null },
    ])
  },
)

// Value: protects=S2's limit on a real bun test: a JSON file that a bunfig.toml test preload imports with { type: 'js' } runs as code (Bun 1.4.5, probed), so the bootstrap still reads it, finds bun:test there and keeps no window, and the hold says why; fails_when=the scan leaves out every file with a JSON extension, so a preload that runs one as code and keeps Bun's own afterAll in it leaves the window, which no replacement guards; why_new=S2 leaves out the files Bun loads as data (a guard of that rule's limit, green on 387d9270, which reads every file); seam=none; no_claim=a loader the import names under a computed value
test(
  'a JSON file that a preload runs as code through an import attribute is read, and its bun:test leaves no window',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = CITED_TEST_ONLY_TEXT

    // Act
    const { result, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload: "import './setup.json' with { type: 'js' }\n",
        files: {
          'setup.json':
            "const { afterAll } = require('bun:test')\nReflect.set(globalThis, 'kept', afterAll)\n",
        },
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      {
        origin: 'cited test',
        window: { absence: NAMES_BUN_TEST },
        absence: NAMES_BUN_TEST,
      },
    ])
  },
)

/** The spellings of an import attribute that names Bun's ts loader for a text file with comments around its colon, each as the preload's text: Bun 1.4.5 runs the text file as TypeScript through each (probed). The last stands after 20,000 comment lines that end in `type`, each of which starts an attempt of the loader check. */
const COMMENTED_CODE_LOADER_SPELLINGS = [
  {
    spelling: 'a block comment before the quoted loader',
    preload: "import './setup.txt' with { type: /* loader override */ 'ts' }\n",
  },
  {
    spelling: 'a block comment before the colon',
    preload: "import './setup.txt' with { type /* a */ : 'ts' }\n",
  },
  {
    spelling: 'line comments on either side of the colon',
    preload:
      "import './setup.txt' with {\n  type // the key\n  : // the loader\n  'ts'\n}\n",
  },
  {
    spelling: 'a block comment, after 20,000 comment lines that end in type',
    preload: `${'// returns the value of the given type\n'.repeat(20_000)}import './setup.txt' with { type: /* note */ 'ts' }\n`,
  },
] as const

// Value: protects=final-range CodeRabbit CLI item 5 on a real bun test: a bunfig.toml test preload imports a text file through an import attribute that names Bun's ts loader with a comment beside its colon, so Bun runs the file as TypeScript (the afterAll it keeps is a function, which the cited test checks), and the bootstrap still reads it, finds bun:test there and keeps no window, and the hold says why, also after 20,000 comment lines that end in type; fails_when=the loader check allows only whitespace around the colon, so the text file counts as data and is never read, and the window stays beside a preload that keeps Bun's own afterAll (the cited test's pause reads inside, 6150b718), or the check reads comments without bound, so Bun's regular-expression engine gives up on the 20,000 lines and answers no match (about 3.6 s, probed), with the same open window; why_new=no case named a code loader with a comment around the colon; seam=none; no_claim=a loader named under a computed value, a comment longer than 256 characters or a fifth comment on one side of the colon (which the check does not read), and a bunfig.toml loader setting (the next test)
for (const { spelling, preload } of COMMENTED_CODE_LOADER_SPELLINGS) {
  test(
    `a text file that a preload runs as code through an import attribute with ${spelling} is read, and its bun:test leaves no window`,
    { timeout: BUN_CASE_TIMEOUT_MS },
    async (t) => {
      // Arrange
      const testText = [
        ...FIXTURE_HEAD,
        "test('cited', () => {",
        "  expect(typeof Reflect.get(globalThis, 'kept')).toBe('function')",
        "  expect(touch('cited test')).toBe(10)",
        '})',
        '',
      ].join('\n')

      // Act
      const { result, pauses, failures } = await pausesBesidePreload(
        t,
        testText,
        {
          preload,
          files: {
            'setup.txt':
              "const { afterAll }: { afterAll: unknown } = require('bun:test')\nReflect.set(globalThis, 'kept', afterAll)\n",
          },
        },
      )

      // Assert
      assert.deepEqual(
        { exitCode: result.exitCode, signal: result.signal, failures },
        { exitCode: 0, signal: null, failures: [] },
        result.output,
      )
      assert.deepEqual(pauses, [
        {
          origin: 'cited test',
          window: { absence: NAMES_BUN_TEST },
          absence: NAMES_BUN_TEST,
        },
      ])
    },
  )
}

// Value: protects=S2's limit through bunfig.toml on a real bun test: the working folder's bunfig.toml maps .txt to Bun's js loader, so a text file that the preload requires runs as code (Bun 1.4.5, probed), and the bootstrap still reads it, finds bun:test there and keeps no window, and the hold says why; fails_when=the scan leaves out every file with a text extension whatever bunfig.toml says, so the window stays beside a preload that keeps Bun's own afterAll in such a file; why_new=S2 leaves out the files Bun loads as data (a guard of that rule's limit, green on 387d9270, which reads every file); seam=none; no_claim=a global .bunfig.toml, whose loader setting bun test ignores (probed)
test(
  'a text file that the working folder’s bunfig.toml runs as code is read, and its bun:test leaves no window',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = CITED_TEST_ONLY_TEXT

    // Act
    const { result, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload: "require('./setup.txt')\n",
        bunfigTail: '\n[loader]\n".txt" = "js"\n',
        files: {
          'setup.txt':
            "const { afterAll } = require('bun:test')\nReflect.set(globalThis, 'kept', afterAll)\n",
        },
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      {
        origin: 'cited test',
        window: { absence: NAMES_BUN_TEST },
        absence: NAMES_BUN_TEST,
      },
    ])
  },
)

// Value: protects=S3 (/gstack-ship pass 3, specialist testing) on a real bun test: a module that the bunfig.toml test preload made, loaded and removed cannot be read when the bootstrap looks, so the bootstrap keeps no window, and the hold names that reason, not that the module names bun:test; fails_when=the hold claims that an unreadable module names bun:test (387d9270), which the run's reason for an unattributed stop would then repeat; why_new=no case removed a module before the bootstrap read it; seam=none; no_claim=a module made by a plugin, which cannot be read the same way
test(
  'a module that ran before the bootstrap and cannot be read leaves no window, for that reason',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = CITED_TEST_ONLY_TEXT

    // Act
    const { result, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload: [
          "import { unlinkSync, writeFileSync } from 'node:fs'",
          "import { join } from 'node:path'",
          '',
          "const madeModule = join(import.meta.dir, 'made-at-preload.cjs')",
          "writeFileSync(madeModule, 'module.exports = 1\\n')",
          'require(madeModule)',
          'unlinkSync(madeModule)',
          '',
        ].join('\n'),
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, failures },
      { exitCode: 0, signal: null, failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      {
        origin: 'cited test',
        window: { absence: CANNOT_BE_READ },
        absence: CANNOT_BE_READ,
      },
    ])
  },
)

// Value: protects=S5 (/gstack-ship pass 3, native adversarial review) on a real bun test: a bunfig.toml test preload makes the listing of Bun's module registry throw, so the bootstrap cannot list the modules that ran before it: it keeps no window, the hold says why, and the cited test still runs and passes; fails_when=the listing's error escapes the bootstrap, so Bun fails the preload and the learner's test never runs (387d9270); why_new=no case made the registry's listing throw; seam=none; no_claim=a module that throws while it is read, which the per-module read already answers
test(
  'a preload that makes the module registry refuse its listing leaves no window, and the cited test still runs',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const testText = CITED_TEST_ONLY_TEXT

    // Act
    const { result, verdict, pauses, failures } = await pausesBesidePreload(
      t,
      testText,
      {
        preload: [
          'const registry = require.cache',
          'const listKeys = Object.keys',
          'Object.keys = (target: object): string[] => {',
          "  if (target === registry) throw new Error('the registry refuses its listing')",
          '  return listKeys(target)',
          '}',
          '',
        ].join('\n'),
      },
    )

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal, verdict, failures },
      { exitCode: 0, signal: null, verdict: 'passed', failures: [] },
      result.output,
    )
    assert.deepEqual(pauses, [
      {
        origin: 'cited test',
        window: { absence: CANNOT_BE_READ },
        absence: CANNOT_BE_READ,
      },
    ])
  },
)

// Value: protects=S1, S2 and S3 in the README (/gstack-ship pass 3): a learner reads that a bunfig.toml test preload, or a module it loads, that names jest while one of them names Bun or the bun module, or that cannot be read, leaves no window, and that Codebook does not read a file Bun loads as data (a package.json with a script named bun:test) unless a loader setting can run it as code; fails_when=the README still names only Bun.jest, says nothing of an unreadable module, or says a data file's words drop the window; why_new=S1, S2 and S3 change which preloads keep the window; seam=none; no_claim=that the bootstrap behaves this way (the real-Bun tests above show it)
test('the README says which preload modules leave no window: Bun’s jest under any name, an unreadable module, and no data file', async () => {
  // Arrange
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )

  // Act
  const section = bunTestSectionOf(readme)

  // Assert
  assert.ok(
    section.includes(
      "or when that preload, or a module it loads, names `bun:test` (an import declaration, `require('bun:test')` or `import()`), or names `jest` while one of these modules names `Bun` or the `bun` module (Bun's `jest` hands out the same functions under any name, as in `const { jest: api } = Bun` or `import { jest } from 'bun'`), or cannot be read, or uses Bun's test functions as globals without importing them (it runs before Codebook's test bootstrap, so it could keep Bun's own functions, which Codebook's do not reach; a preload whose modules do none of this, such as one that only registers happy-dom's globals, keeps the window, and Codebook does not read a file that Bun loads as data, such as a `package.json` with a script named `bun:test` or a TOML, YAML, text or WebAssembly file, unless the working folder's `bunfig.toml` names a loader, or a module names a code loader in an import attribute or a plugin, such as `with { type: 'ts' }`, which can run such a file as code)",
    ),
  )
  assert.ok(!section.includes('or `Bun.jest`, or uses'))
})

// Value: protects=S1, S2 and S3 in the help an agent reads (/gstack-ship pass 3): the bun-test window limit names a preload module that names jest while one of them names Bun or the bun module, one that cannot be read, and the data files Codebook does not read unless a loader setting can run them as code; fails_when=the help still names only Bun.jest, says nothing of an unreadable module, or says a data file's words drop the window, so an agent explains a lost window wrongly; why_new=S1, S2 and S3 change which preloads keep the window; seam=none; no_claim=that the bootstrap behaves this way (the real-Bun tests above show it)
test('the help says which preload modules leave no window: Bun’s jest under any name, an unreadable module, and no data file', () => {
  // Arrange
  const limits = nodeTestBunHelp().limits.join('\n')

  // Act
  const namesScan = limits.includes(
    "or when that preload, or a module it loads, names bun:test (an import declaration, require('bun:test') or import()), or names jest while one of these modules names Bun or the bun module (Bun's jest hands out the same functions under any name, as in const { jest: api } = Bun or import { jest } from 'bun'), or cannot be read, or uses Bun's test functions as globals without importing them (it runs before Codebook's test bootstrap, so it could keep Bun's own functions, which Codebook's do not reach; a preload whose modules do none of this, such as one that only registers happy-dom's globals, keeps the window, and Codebook does not read a file that Bun loads as data, such as a package.json with a script named bun:test or a TOML, YAML, text or WebAssembly file, unless the working folder's bunfig.toml names a loader, or a module names a code loader in an import attribute or a plugin, such as with { type: 'ts' }, which can run such a file as code)",
  )

  // Assert
  assert.equal(namesScan, true)
  assert.ok(!limits.includes('or Bun.jest, or uses'))
})
