// Shared slice-local constants, runtime window protocol, and path resolvers for `adapter: "node-native"` (`node --test`).
// Imports only Node built-ins (`node:path`, `node:url`) so the bundled preload (`nodeNativeTestBootstrap.ts`) and NDJSON reporter (`nodeNativeTestReporter.ts`) stay zero-dependency when loaded into the learner's Node process.
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { OneBasedColumn, OneBasedLine, StopNumber } from './domainTypes'
import {
  FOLLOWED_TEST_RUNNER_NAMES,
  type FollowedTestRunner,
} from './packageTestRunnerConstants'

/** Minimum Codebook MCP API version that accepts `adapter: "node-native"` in a `node-test` configuration. */
export const NODE_NATIVE_TEST_API = '1.55'

/** The `version` a node-test history header is written with for an `adapter: "node-native"` run; older Codebook builds read headers 1–3 only, so they skip version 4 histories and keep their files on disk. */
export const NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION = 4

/** The `version` a node-test history's header is raised to right before its first entry that holds a fact older builds do not know, a stop with `attribution: "timing"` ({@link NODE_TEST_TIMING_STOP_TEXT}) or with `ownTimeout` ({@link ownTimeoutText}). Older Codebook builds read headers 1–5 only, so they skip such a history and keep its files on disk, while a history without such an entry keeps its runner's header. */
export const NODE_TEST_HISTORY_ADDED_FACTS_HEADER_VERSION = 6

/** What a run says when it could not switch off the timeout its test gives itself, or cannot tell that it did ({@link ownTimeoutText}); it stands beside whatever the test runner then reports. */
export const NODE_TEST_PAUSES_COUNT_TEXT =
  "Pauses count towards this test's own timeout in this run."

/** Environment variable carrying the per-run random window token to `nodeNativeTestBootstrap.ts`; the preload reads and deletes it from `process.env` immediately on load before user code runs. */
export const NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE =
  'CODEBOOK_NODE_NATIVE_TEST_WINDOW'

/** Bundled filename of the `--import` preload for `adapter: "node-native"`. */
export const NODE_NATIVE_TEST_BOOTSTRAP_FILE_NAME = 'nodeNativeTestBootstrap.js'

/** Bundled filename of the `--test-reporter` module for `adapter: "node-native"`. */
export const NODE_NATIVE_TEST_REPORTER_FILE_NAME = 'nodeNativeTestReporter.js'

/** Glob metacharacters and extglob starters that Node 24's `node --test` expands in positional file arguments (`*`, `?`, `[`, `]`, `\`, `{`, `}`, `!(`, `+(`, `@(`). */
export const NODE_NATIVE_TEST_GLOB_METACHARACTER_PATTERN = /[*?[\]\\{}]|[!+@]\(/

/** Absolute path to the compiled `nodeNativeTestBootstrap.js` beside this module (in both `dist/` and packaged VSIX `dist/extension.js`). */
export const NODE_NATIVE_TEST_BOOTSTRAP = join(
  __dirname,
  'nodeNativeTestBootstrap.js',
)

/** `file://` URL passed to Node's `--import` for `nodeNativeTestBootstrap.js`. */
export const NODE_NATIVE_TEST_BOOTSTRAP_URL = pathToFileURL(
  NODE_NATIVE_TEST_BOOTSTRAP,
).href

/** Absolute path to the compiled `nodeNativeTestReporter.js` beside this module (in both `dist/` and packaged VSIX `dist/extension.js`). */
export const NODE_NATIVE_TEST_REPORTER = join(
  __dirname,
  'nodeNativeTestReporter.js',
)

/** `file://` URL passed to Node's `--test-reporter=` for `nodeNativeTestReporter.js`. */
export const NODE_NATIVE_TEST_REPORTER_URL = pathToFileURL(
  NODE_NATIVE_TEST_REPORTER,
).href

/** Internal symbol shared in-process under `--test-isolation=none` so `nodeNativeTestReporter.ts` recovers original caller `file`/`line`/`column` captured by `nodeNativeTestBootstrap.ts` when `node:test`'s own event file points to the bootstrap shim. */
export const NODE_NATIVE_TEST_CALLSITE_SYMBOL = Symbol.for(
  'codebook.nodeNativeTest.callSites.v1',
)

/** Maximum bytes read from a private `node-native` NDJSON report file (1 MiB). */
export const NODE_NATIVE_TEST_REPORT_LIMIT_BYTES = 1_048_576

/** Maximum milliseconds waited when reading the synchronous test-window state over CDP at a `node-native` pause. */
export const NODE_NATIVE_TEST_WINDOW_READ_TIMEOUT_MS = 5_000

/** Maximum characters kept when formatting colliding title paths in a `node-native` report refusal. */
export const NODE_NATIVE_TEST_LISTED_TITLES_LIMIT_CHARS = 512

/** Maximum enclosing suite + leaf title depth mirrored for zero-dep preload/reporter bounds. */
export const NODE_NATIVE_TEST_TITLE_PATH_LIMIT = 16

/**
 * Explains that a run ended before a stop that paused only outside the cited test (module initialization, hooks, their timers and servers, another test, or after the test ended).
 * Called by {@link OwnedNodeTestRun} for a run it follows with a preload, and by `nodeTestNativeHelp`.
 *
 * @param adapter - The run's adapter.
 * @returns The sentences for the run's early-exit error.
 * @example followedTestOutsideStopText('mocha') // => 'On mocha, Codebook counts a declared stop only while …'
 */
export function followedTestOutsideStopText(
  adapter: FollowedTestRunner,
): string {
  return `On ${adapter}, Codebook counts a declared stop only while the cited test body runs, in work the test started or in work without an async context of its own (an event of a connection to a server the test opened, for example). The stop paused only outside the cited test (module initialization, a hook that runs before or after tests, a timer or server of theirs, or after the test ended); declare a line the cited test reaches while it runs.`
}

/** What a stop with `attribution: "timing"` is, in the words the run, the saved history and the test replay show beside it, so nobody reads it as called by the test, nor as called by an event: only the overlap was observed. */
export const NODE_TEST_TIMING_STOP_TEXT =
  'This code ran while the test was running; Codebook cannot tell what called it.'

/**
 * Why a pause in work without an async context of its own is not counted although the test body runs, as `nodeNativeTestBootstrap.ts` answers it:
 * - `other-server`: a server that a hook, the loading file or other work opened accepted a connection, whose events have no async context either
 * - `other-work`: another tracked hook or test runs beside the test body
 * - `unmarked-load`: the test file did not load in the async context the bootstrap gave it, so a timer the file set while it loaded reads as work without a context too
 */
export type NodeNativeTimingDoubt =
  'other-server' | 'other-work' | 'unmarked-load'

/** The sentence of each {@link NodeNativeTimingDoubt}, journaled as the `reason` of `node-test.stop-outside-test` and appended to the run's early-exit error. */
export const NODE_NATIVE_TIMING_DOUBT_TEXT: Readonly<
  Record<NodeNativeTimingDoubt, string>
> = {
  'other-server':
    'An event without an async context of its own ran the line while the cited test ran, but a server opened outside the test (by a hook or while the file loaded) had accepted a connection too, so Codebook cannot tell whose event it was.',
  'other-work':
    'An event without an async context of its own ran the line while the cited test ran, but a hook or another test ran at the same time, so Codebook cannot tell whose event it was.',
  'unmarked-load':
    'An event without an async context of its own ran the line while the cited test ran, but this Node.js did not keep the async context the test file loaded in, so Codebook cannot tell it from work the file started while it loaded.',
}

/** Explains that the cited test ran alone without reaching a declared line. Called by {@link OwnedNodeTestRun} and by `nodeTestNativeHelp`. @example followedTestUnreachedStopText('jest') // => 'The cited Jest test ran alone without …' */
export function followedTestUnreachedStopText(
  adapter: FollowedTestRunner,
): string {
  const test =
    adapter === 'node-native'
      ? 'node:test leaf'
      : `${FOLLOWED_TEST_RUNNER_NAMES[adapter]} test`
  return `The cited ${test} ran alone without reaching the declared line; check that the cited test body executes that line.`
}

/** Names the runner of a followed run at the start of a sentence. Called where a run says what its runner did. @example followedTestRunnerText('node-native') // => "Node's test runner" */
export function followedTestRunnerText(
  adapter: FollowedTestRunner = 'node-native',
): string {
  return adapter === 'node-native'
    ? "Node's test runner"
    : FOLLOWED_TEST_RUNNER_NAMES[adapter]
}

/** Execution phase tracked synchronously by `nodeNativeTestBootstrap.ts` via `AsyncLocalStorage`. */
export type NodeNativeTestWindowPhase =
  'outside' | 'hook' | 'beforeEach' | 'afterEach' | 'test'

/** Synchronous test-window state returned over CDP at a `node-native` pause. */
export type NodeNativeTestWindow = {
  phase: NodeNativeTestWindowPhase
  titlePath: string[] | null
  registrationsCount: number
  testsEntered: number
  /** True when Node's built-in `getTestContext()` reports an active non-root test/suite context that bypassed the bootstrap's `node:test` wrapper (for example `process.getBuiltinModule('node:test')`). */
  untracked: boolean
  /** Present only when the paused work has no async context of its own while a tracked test body runs: that test's title path, and why the pause cannot be counted as the test's by its timing, when it cannot. */
  runningTest?: { titlePath: string[]; doubt?: NodeNativeTimingDoubt }
  /** The timeout that the cited test, or a suite around it, gives itself and the bootstrap switched off; absent for a test without one. */
  ownTimeoutOffMs?: number
}

/** One caller declaration site recovered via V8 `Error.prepareStackTrace` (`CallSite`). */
export type NodeNativeCallSite = {
  file: string
  line: OneBasedLine
  column: OneBasedColumn
}

/** In-process call-site lookup populated by `nodeNativeTestBootstrap.ts` and read by `nodeNativeTestReporter.ts` only when `node:test` attributes an event to the bootstrap shim file. */
export type NodeNativeCallSiteRegistry = Readonly<{
  isBootstrapFile: (file: string) => boolean
  consume: (titlePath: readonly string[]) => NodeNativeCallSite | undefined
  consumeHookFailure: () => NodeNativeCallSite | undefined
}>

/** What to do about a {@link NodeNativeTimingDoubt}, after its sentence in the run's early-exit error. */
export const NODE_NATIVE_TIMING_DOUBT_ADVICE =
  'Declare a line the test reaches by its own calls, or cite a test that opens its server itself.'

/**
 * Names the non-enumerable `globalThis` property holding one `node-native` run's synchronous window reader.
 *
 * Why it exists: keying the global reader behind a per-run random 128-bit token deleted from `process.env` at preload prevents user tests from reading or forging window state by guessing a static global name.
 * Called by `nodeNativeTestBootstrap.ts` when installing the reader and by {@link nodeNativeTestWindowExpression} when evaluating over CDP.
 *
 * @param token - Per-run lowercase hex token.
 * @returns Non-enumerable property name on `globalThis`.
 * @example
 * ```ts
 * nodeNativeTestWindowGlobalName('0f3c9a1e') // => '__codebookNodeNativeTestWindow_0f3c9a1e'
 * ```
 */
export function nodeNativeTestWindowGlobalName(token: string): string {
  return `__codebookNodeNativeTestWindow_${token}`
}

/**
 * Builds the CDP `Runtime.evaluate` expression that synchronously reads the current `AsyncLocalStorage` test-window state of a paused `node-native` process.
 *
 * Why it exists: `--test-reporter` runs asynchronously on a buffered stream after test execution, so pause-time attribution must read synchronous `AsyncLocalStorage` state directly at the breakpoint pause.
 * Called by {@link OwnedNodeTestRun} at each `node-native` pause on a declared stop and by `nodeNativeTest.test.ts`.
 *
 * @param token - Per-run window token passed to the bootstrap.
 * @returns JavaScript expression evaluating to {@link NodeNativeTestWindow} or `null`.
 * @example
 * ```ts
 * nodeNativeTestWindowExpression('0f3c9a1e')
 * // => '(() => { const reader = globalThis["__codebookNodeNativeTestWindow_0f3c9a1e"]; return typeof reader === "function" ? reader() : null })()'
 * ```
 */
export function nodeNativeTestWindowExpression(token: string): string {
  return `(() => { const reader = globalThis[${JSON.stringify(nodeNativeTestWindowGlobalName(token))}]; return typeof reader === "function" ? reader() : null })()`
}

/**
 * Words the stop-attribution refusal when Codebook could not confirm the synchronous test window at a `node-native` pause.
 *
 * Why it exists: `OwnedNodeTestRun` and `nodeTestNativeHelp` share one wording so help docs and runtime refusals stay identical.
 * Called by {@link OwnedNodeTestRun} when CDP window reads fail or detect an untracked `node:test` handle (`registrationsCount === 0`), and by `nodeTestNativeHelp`.
 *
 * @param testFile - Configuration's repository-relative `testFile`.
 * @param stopNumber - One-based declared stop number (or placeholder string in help).
 * @param reason - Optional concrete cause (for example `process.getBuiltinModule('node:test')` bypass).
 * @returns The refusal sentence stored in `stops-unattributed` and the history seal.
 * @example
 * ```ts
 * unconfirmedNodeNativeTestWindowText('scripts/rate.test.mts', 1)
 * ```
 */
export function unconfirmedNodeNativeTestWindowText(
  testFile: string,
  stopNumber: StopNumber | string,
  reason?: string,
): string {
  const detail = reason ? ` (${reason})` : ''
  return `Codebook could not confirm whether the cited test of ${testFile} was executing when declared stop ${stopNumber} paused${detail}: module initialization, a hook, or a test that Codebook does not follow may have run the stop's line, so no stop of the run can be attributed to the cited test; Codebook requires a verified pause inside the cited test body.`
}

/**
 * Recovery guidance for an `adapter: "node-native"` (`node --test`) run that ended before its first stop (early exit, 0-match pattern, non-erasable TS syntax, or unreached stop), replacing {@link NODE_TEST_VITEST_FAILED_RECOVERY}.
 * Set as {@link StudyError.recoveryOverride} by {@link OwnedNodeTestRun.explainEarlyExit}.
 */
export const NODE_TEST_NODE_NATIVE_FAILED_RECOVERY =
  "Node's built-in test runner (`node --test`) ended the run before the test's first stop; no stop was recorded and no learning was saved. Read the cause for Node's own error (it is also in the Codebook test output) and fix what it names in the test's working folder, for example install the missing dependency, replace non-erasable TypeScript syntax, move a stop into the cited test body, or make testTitles name the cited test exactly. Then start a new run deliberately with a new key; never retry automatically."

/**
 * Words the stop-attribution withdrawal when a runner that Codebook follows entered more than one test before or at a declared stop pause.
 *
 * Why it exists: a title pattern can match two tests whose space-joined titles collide, so entering a second test withdraws stop attribution immediately.
 * Called by {@link OwnedNodeTestRun} and `nodeTestNativeHelp`.
 *
 * @param entered - Number of tests entered so far (or placeholder string in help).
 * @param testFile - Configuration's repository-relative `testFile`.
 * @param stopNumber - One-based declared stop number (or placeholder string in help).
 * @param adapter - The run's adapter; Node's own runner by default.
 * @returns The withdrawal sentence.
 * @example
 * ```ts
 * severalNodeNativeTestsEnteredText(2, 'scripts/rate.test.mts', 1)
 * ```
 */
export function severalNodeNativeTestsEnteredText(
  entered: number | string,
  testFile: string,
  stopNumber: StopNumber | string,
  adapter?: FollowedTestRunner,
): string {
  return `${followedTestRunnerText(adapter)} had entered ${entered} tests of ${testFile} when declared stop ${stopNumber} paused, so no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.`
}

/**
 * Words the `INVALID_CONFIGURATION` refusal when a `node-native` test file's path relative to its working folder contains glob metacharacters or extglob starters expanded by `node --test`.
 *
 * Why it exists: Node 24's `node --test` treats positional file arguments as minimatch glob patterns with extglobs enabled and does not treat backslash escapes as literal paths, so paths containing `*`, `?`, `[`, `]`, `\`, `{`, `}`, `!(`, `+(`, or `@(` can run unverified sibling files or match nothing.
 * Called by {@link planNodeNativeTestExecution}, {@link prepareNodeNativeTestLaunch}, {@link buildNodeNativeTestArgs}, and {@link nodeTestNativeHelp}.
 *
 * @param testPath - Working-folder-relative POSIX test path (for example `./app/users/[id]/route.test.mjs`).
 * @returns The refusal sentence.
 * @example
 * ```ts
 * nodeNativeTestGlobPathRefusalText('./app/users/[id]/route.test.mjs')
 * ```
 */
export function nodeNativeTestGlobPathRefusalText(testPath: string): string {
  return `node-test cannot run ${testPath} with adapter "node-native": Node's \`node --test\` treats positional arguments as glob patterns, and this path relative to its working folder contains glob metacharacters (*, ?, [, ], \\, {, }) or extglob starters (\`!(\`, \`+(\`, or \`@(\`). Rename or move the test file (or place a package.json inside the folder holding those characters so the working-folder-relative path contains none), then start the test again.`
}
