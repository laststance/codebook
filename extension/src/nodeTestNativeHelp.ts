import { NODE_TEST_OWN_TIMEOUT_HELP } from './constants'
import { nodeOptionsHelp } from './nodeOptionsHelp'
import {
  NODE_NATIVE_TEST_API,
  followedTestOutsideStopText,
  NODE_NATIVE_TEST_REPORT_LIMIT_BYTES,
  followedTestUnreachedStopText,
  NODE_NATIVE_TIMING_DOUBT_TEXT,
  NODE_TEST_TIMING_STOP_TEXT,
  nodeNativeTestGlobPathRefusalText,
  severalNodeNativeTestsEnteredText,
  unconfirmedNodeNativeTestWindowText,
} from './nodeTestNativeConstants'
import { testFileAdapterMismatchText } from './utils/assertTestFileFitsAdapter'
import { nodeTestPlanChangedText } from './utils/nodeTestPlanChangedText'
import { NODE_NATIVE_REPORT_REFUSAL } from './utils/verifyNodeNativeTestResult'

/**
 * The `nodeNative` section of `codebook://help/node-test`: documents `adapter: "node-native"` (`node --test`), its working folder, command, space-joined title pattern, synchronous `AsyncLocalStorage` stop attribution, exact refusals, results, and limits.
 *
 * Why it exists: mirrors {@link nodeTestBunHelp} by sharing refusal builders directly from the runtime implementation so published help and runtime errors never diverge.
 * Called by `resources.ts` when serving `codebook://help/node-test` (wired during integration).
 *
 * @returns JSON-serializable help section for `adapter: "node-native"`.
 * @example nodeTestNativeHelp().declare // => 'Declare adapter "node-native" (API 1.55 or later) …'
 */
export function nodeTestNativeHelp() {
  return {
    declare: `Declare adapter "node-native" (API ${NODE_NATIVE_TEST_API} or later) when the test file runs under Node's built-in test runner (\`node --test\`, using \`node:test\`), whatever the file is called: Codebook gives Node that one file. Node loads .js, .mjs, .cjs, .ts, .mts and .cts by itself; for JSX and TSX the project's own loader has to be declared in nodeOptions. The adapter is declared, never detected.`,
    workingFolder:
      'The test runs in its working folder: the nearest directory at or above the test file inside the repository that holds a package.json (or the repository root when none does). The run manifest records runner "node-native" and repository-relative workingFolder ("." at the root).',
    prerequisite:
      'External Node.js 24 or later (codebook.nodeExecutable) and the native debugger; no Vitest installation or Bun runtime is required. Native Node 24 type stripping supports erasable TypeScript syntax (.ts, .mts, .cts) directly without tsx.',
    nodeOptions: nodeOptionsHelp('test'),
    command:
      "Codebook runs `node --inspect-brk=127.0.0.1:<port> --require <baselineTierOff> [declared Node flags and --conditions] --import <nodeNativeTestBootstrap> [--import <declared module>] --test --test-isolation=none --test-name-pattern=^<space-joined-escaped-titles>$ --test-reporter=spec --test-reporter-destination=stdout --test-reporter=<nodeNativeTestReporter> --test-reporter-destination=<private-0700-report> ./<testPath>` with Codebook's restricted test environment (CI=true, NODE_ENV=test) in an owned process group.",
    titlePattern: `testTitles lists every enclosing describe()/suite() title, outermost first, followed by the leaf it()/test() title. Codebook joins them with a single space, escapes regular-expression metacharacters, and anchors both ends (^…$) because Node's testMatchesPattern joins ancestor titles with spaces. Imperative nested t.test() subtests inside test() are skipped with 0 matches when the parent test() title does not match ^…$; cite a standalone top-level test() or group tests with describe()/suite(). Because Node has no dry-run listing, colliding titles (such as describe("A") > it("B") beside top-level it("A B")) both run and are detected and rejected after execution from the private NDJSON report ("${NODE_NATIVE_REPORT_REFUSAL.severalTests('<N>', '<testFile>', '<their title paths>')}"), withdrawing stop attribution.`,
    refusals: [
      {
        code: 'INVALID_CONFIGURATION',
        when: 'adapter "node-native" with a test file that unconditionally loads bun:test',
        message: testFileAdapterMismatchText(
          'node-native',
          '<testFile>',
          'bun:test',
        ),
      },
      {
        code: 'INVALID_CONFIGURATION',
        when: 'adapter "node-native" with a test file that unconditionally loads vitest',
        message: testFileAdapterMismatchText(
          'node-native',
          '<testFile>',
          'vitest',
        ),
      },
      {
        code: 'INVALID_CONFIGURATION',
        when: 'the working folder or cited test file (canonical path or SHA-256) changed between planning and launch',
        message: nodeTestPlanChangedText('<testFile>', '<what changed>'),
      },
      {
        code: 'INVALID_CONFIGURATION',
        when: 'the test file path relative to its working folder contains Node glob metacharacters (*, ?, [, ], \\, {, }) or extglob starters (`!(`, `+(`, or `@(`)',
        message: nodeNativeTestGlobPathRefusalText('./<testPath>'),
      },
      {
        code: 'INVALID_CONFIGURATION',
        when: 'adapter "node-native" with a test file that unconditionally loads vite-plus/test',
        message: testFileAdapterMismatchText(
          'node-native',
          '<testFile>',
          'vite-plus/test',
        ),
      },
      {
        code: 'INVALID_CONFIGURATION',
        when: 'a declared nodeOptions import does not resolve from the working folder to a file inside the repository, or Node does not know a declared option',
        message:
          'node-test preparation refused: nodeOptions name the import <module>, which …',
      },
    ],
    results: [
      `Codebook verifies the private 0700 NDJSON report after confirmed process-group exit using a bounded O_NOFOLLOW regular-file read (limit ${NODE_NATIVE_TEST_REPORT_LIMIT_BYTES} bytes). Exactly one executed leaf matching the exact testTitles array and canonical testFile, plus a terminal test:complete summary, is required. Report refusals: "${NODE_NATIVE_REPORT_REFUSAL.noReport}", "${NODE_NATIVE_REPORT_REFUSAL.incomplete}", "${NODE_NATIVE_REPORT_REFUSAL.noMatch('<testFile>')}", "${NODE_NATIVE_REPORT_REFUSAL.severalTests('<N>', '<testFile>', '<their title paths>')}", "${NODE_NATIVE_REPORT_REFUSAL.differentTest('<its title path>')}", "${NODE_NATIVE_REPORT_REFUSAL.otherFile('<file>')}", "${NODE_NATIVE_REPORT_REFUSAL.missingFile}", "${NODE_NATIVE_REPORT_REFUSAL.hookFailed('<testFile>')}", "${NODE_NATIVE_REPORT_REFUSAL.cancelled('<testFile>')}", "${NODE_NATIVE_REPORT_REFUSAL.skipped('<testFile>')}", "${NODE_NATIVE_REPORT_REFUSAL.todo('<testFile>')}", "${NODE_NATIVE_REPORT_REFUSAL.countMismatch}", "${NODE_NATIVE_REPORT_REFUSAL.unreadable}", and "${NODE_NATIVE_REPORT_REFUSAL.tooLarge(NODE_NATIVE_TEST_REPORT_LIMIT_BYTES)}".`,
      `When a test exits before a declared stop, Codebook reads the private NDJSON report first and reports any pattern/report problem; otherwise it appends "${followedTestOutsideStopText('node-native')}" if the stop paused only outside the cited test body, or "${followedTestUnreachedStopText('node-native')}".`,
      `A stop counts as the cited test's when the test's own work reaches it (its calls, awaits, timers, streams and the request handlers of a server it opened), and also when work without an async context of its own reaches it while the cited test, and only that test, runs: Node 24 gives the events of an accepted connection (its close, its end, a plain socket's data) and all they start no async context, so library code that a disconnecting client runs counts this way. Such a stop carries attribution "timing" and attributionNote in nodeTest.stops, in its node-stops/<index> resource and in the saved history's events: "${NODE_TEST_TIMING_STOP_TEXT}" Say so when you explain it, and write neither that the test called it nor that an event did; the test replay shows the same sentence. A stop without attribution is the test's own work.`,
      `Work that Codebook cannot tell from other work is resumed, not counted: node-test.stop-outside-test then names the reason, and the error of a run that ends before the stop repeats it. The reasons: "${NODE_NATIVE_TIMING_DOUBT_TEXT['other-server']}", "${NODE_NATIVE_TIMING_DOUBT_TEXT['other-work']}" and "${NODE_NATIVE_TIMING_DOUBT_TEXT['unmarked-load']}"`,
      `If the report cannot confirm exclusive execution of the cited leaf, or if a pause occurred after a second test entered ("${severalNodeNativeTestsEnteredText('<N>', '<testFile>', '<K>')}") or with an unconfirmed synchronous test window ("${unconfirmedNodeNativeTestWindowText('<testFile>', '<K>')}"), Codebook withdraws stop attribution and seals the history partial with unattributedStops.`,
    ],
    limits: [
      'Stop attribution uses synchronous AsyncLocalStorage wrapped around ESM import and CJS require of node:test via Node 24 registerHooks: pauses during module initialization (phase "outside"), before/after hooks (phase "hook"), beforeEach (phase "beforeEach"), afterEach (phase "afterEach"), or another test body are distinguished even across awaits and never attributed to the cited test, and neither is what they started, also while the cited test runs: a timer the file set while it loaded, the timer of a hook, the request handler of a server a hook opened, or anything after the test ended or timed out.',
      "The events of a connection to a server that a before or beforeEach hook, or the loading file, opened are never the cited test's, and once such a server accepted a connection, no event without an async context counts any more in that run: cite a test that opens its server itself.",
      NODE_TEST_OWN_TIMEOUT_HELP,
      'If a test bypasses import/require("node:test") (for example via process.getBuiltinModule("node:test")), registrationsCount remains 0 and Codebook marks node-test.test-window-unconfirmed and withdraws stop attribution truthfully rather than claiming a verified test-body pause.',
      "Post-run NDJSON verification detects title collisions after execution rather than preventing them before launch because Node's --test-name-pattern has no dry-run listing.",
      "Non-erasable TypeScript syntax (such as enum or parameter properties) fails under Node 24 strip-only mode; Codebook surfaces Node's diagnostic output truthfully.",
      'Saved node-native histories use header format version 4 (node-tests.v1), or 5 for a run that declares nodeOptions, leaving v1–v3 histories untouched and allowing older Codebook builds to skip v4 histories safely; a history with a stop of attribution "timing" uses version 6, which builds that know only versions 4 and 5 skip the same way.',
    ],
  }
}
