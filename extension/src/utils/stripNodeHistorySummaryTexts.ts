import type { BashScriptHistorySummary } from '../bashScriptHistoryTypes'
import type { NodeHistorySummary } from '../nodeHistorySummary'
import type { NodeScriptHistorySummary } from '../nodeScriptHistoryTypes'
import type { NodeServerHistorySummary } from '../nodeServerHistoryTypes'
import type { PhpTestHistorySummary } from '../phpTestHistoryTypes'
import type { RustBinHistorySummary } from '../rustBinHistoryTypes'
import type { RustTestHistorySummary } from '../rustTestHistoryTypes'
import type { SwiftTestHistorySummary } from '../swiftTestHistoryTypes'

import { stripTerminalControls } from './stripTerminalControls'

/** Strips the controls from the capture reasons' texts of a node run summary. */
function stripReasons<Reason extends { text: string }>(
  reasons: readonly Reason[],
): Reason[] {
  return reasons.map((reason) => ({
    ...reason,
    text: stripTerminalControls(reason.text),
  }))
}

/** The words every node run summary records beside its question: the saved title and the reason. */
function stripRunSummaryTexts(
  summary:
    | NodeServerHistorySummary
    | NodeScriptHistorySummary
    | RustTestHistorySummary
    | RustBinHistorySummary
    | SwiftTestHistorySummary
    | BashScriptHistorySummary
    | PhpTestHistorySummary,
) {
  return {
    question: stripTerminalControls(summary.question),
    ...(summary.title ? { title: stripTerminalControls(summary.title) } : {}),
    ...(summary.reason
      ? { reason: stripTerminalControls(summary.reason) }
      : {}),
    captureMissing: stripReasons(summary.captureMissing),
  }
}

/** A server history's recorded words are its question, saved title, request line and capture reasons. */
function stripServerSummaryTexts(
  summary: NodeServerHistorySummary,
): NodeServerHistorySummary {
  return {
    ...summary,
    ...stripRunSummaryTexts(summary),
    requestLine: stripTerminalControls(summary.requestLine),
    ...(summary.requestFailureCode
      ? {
          requestFailureCode: stripTerminalControls(summary.requestFailureCode),
        }
      : {}),
    ...(summary.signInLine
      ? { signInLine: stripTerminalControls(summary.signInLine) }
      : {}),
    ...(summary.requests
      ? {
          requests: summary.requests.map(({ requestLine, answer }) => ({
            requestLine: stripTerminalControls(requestLine),
            answer: stripTerminalControls(answer),
          })),
        }
      : {}),
  }
}

/** The declared test of a Rust, Swift or PHP test history, free of controls. Called by {@link stripNodeHistorySummaryTexts}. @example stripNamedTest({ testFile: 'a.rs', testName: 'x\u202Ey' }).testName // => 'xy' */
function stripNamedTest(summary: { testFile: string; testName: string }) {
  return {
    testFile: stripTerminalControls(summary.testFile),
    testName: stripTerminalControls(summary.testName),
  }
}

/** The histories {@link stripCommandSummaryTexts} strips. */
type CommandHistorySummary =
  | RustBinHistorySummary
  | SwiftTestHistorySummary
  | BashScriptHistorySummary
  | PhpTestHistorySummary

/** The recorded words of a Swift test history (the package's folder, or the command and the test's file, and the test's name), beside its question, title and capture reasons. Called by {@link stripCommandSummaryTexts}. */
function stripSwiftSummaryTexts(
  summary: SwiftTestHistorySummary,
): SwiftTestHistorySummary {
  if (summary.adapter === 'swift-package')
    return {
      ...summary,
      ...stripRunSummaryTexts(summary),
      packageRoot: stripTerminalControls(summary.packageRoot),
      testName: stripTerminalControls(summary.testName),
    }
  return {
    ...summary,
    ...stripRunSummaryTexts(summary),
    ...stripNamedTest(summary),
    command: stripTerminalControls(summary.command),
  }
}

/** The recorded words of a Rust binary history (package, binary, example and folder), a Swift test history, a Bash script history (script and folder) or a PHP test history (folder, test file and name), beside its question, title and capture reasons. Called by {@link stripNodeHistorySummaryTexts}. */
function stripCommandSummaryTexts(
  summary: CommandHistorySummary,
): CommandHistorySummary {
  if (summary.profile === 'rust-bin') return stripRustBinSummaryTexts(summary)
  if (summary.profile === 'swift-test') return stripSwiftSummaryTexts(summary)
  if (summary.profile === 'php-test')
    return {
      ...summary,
      ...stripRunSummaryTexts(summary),
      ...stripNamedTest(summary),
      packageRoot: stripTerminalControls(summary.packageRoot),
    }
  return {
    ...summary,
    ...stripRunSummaryTexts(summary),
    script: stripTerminalControls(summary.script),
    cwd: stripTerminalControls(summary.cwd),
  }
}

/** The file and titles of a node-test history, free of controls. Called by {@link stripNodeHistorySummaryTexts}. @example stripTestSummaryTexts({ testFile: 'a.test.ts' }) // => { testFile: 'a.test.ts' } */
function stripTestSummaryTexts(summary: {
  testFile: string
  testTitles?: string[]
}) {
  return {
    ...summary,
    testFile: stripTerminalControls(summary.testFile),
    ...(summary.testTitles
      ? { testTitles: summary.testTitles.map(stripTerminalControls) }
      : {}),
  }
}

/**
 * Strips a script history's recorded words: its question, saved title, entry file, Node options and capture reasons.
 * Called by {@link stripNodeHistorySummaryTexts}.
 * @param summary - The script history's summary.
 * @returns The summary with each text stripped.
 * @example stripScriptSummaryTexts({ ...summary, entry: 'a\u202Eb.mjs' }).entry // => 'ab.mjs'
 */
function stripScriptSummaryTexts(
  summary: NodeScriptHistorySummary,
): NodeScriptHistorySummary {
  return {
    ...summary,
    ...stripRunSummaryTexts(summary),
    entry: stripTerminalControls(summary.entry),
    ...(summary.nodeOptions === undefined
      ? {}
      : { nodeOptions: stripTerminalControls(summary.nodeOptions) }),
  }
}

/**
 * Strips a Rust binary history's recorded words: its question, saved title, package, binary and example names, working folder and capture reasons.
 * Called by {@link stripCommandSummaryTexts}.
 * @param summary - The Rust binary history's summary.
 * @returns The summary with each text stripped; a name it does not have stays absent.
 * @example stripRustBinSummaryTexts({ ...summary, binName: 'a\u202Eb' }).binName // => 'ab'
 */
function stripRustBinSummaryTexts(
  summary: RustBinHistorySummary,
): RustBinHistorySummary {
  const { packageName, binName, exampleName, cwd } = summary
  const names = Object.entries({ packageName, binName, exampleName }).flatMap(
    ([name, text]) => (text ? [[name, stripTerminalControls(text)]] : []),
  )
  return {
    ...summary,
    ...stripRunSummaryTexts(summary),
    ...Object.fromEntries(names),
    cwd: stripTerminalControls(cwd),
  }
}

/**
 * Removes terminal and bidirectional controls from the recorded test file and titles of a Saved studies catalog entry, so a U+202E in a test title cannot reorder the text the Study message or a notice prints about a saved test replay (F131); called by the Study workspace for each catalog entry it sends or names, and by {@link sanitizeNodeTestHistory} for an opened replay's configuration.
 * The entry's identity and every other field are untouched.
 * @param summary - A catalog entry as the history store lists it.
 * @returns The entry with its test file and titles free of controls; the input is not changed.
 * @example stripNodeHistorySummaryTexts({ testFile: 'a.test.ts', testTitles: ['x\u202Ey'] }).testTitles // => ['xy']
 */
export function stripNodeHistorySummaryTexts<
  Summary extends { testFile: string; testTitles?: string[] },
>(summary: Summary): Summary
export function stripNodeHistorySummaryTexts(
  summary: NodeServerHistorySummary,
): NodeServerHistorySummary
export function stripNodeHistorySummaryTexts(
  summary: NodeScriptHistorySummary,
): NodeScriptHistorySummary
export function stripNodeHistorySummaryTexts(
  summary: RustBinHistorySummary,
): RustBinHistorySummary
export function stripNodeHistorySummaryTexts(
  summary: SwiftTestHistorySummary,
): SwiftTestHistorySummary
export function stripNodeHistorySummaryTexts(
  summary: BashScriptHistorySummary,
): BashScriptHistorySummary
export function stripNodeHistorySummaryTexts(
  summary: PhpTestHistorySummary,
): PhpTestHistorySummary
export function stripNodeHistorySummaryTexts(
  summary: NodeHistorySummary | { testFile: string; testTitles?: string[] },
): unknown {
  if ('profile' in summary && summary.profile === 'node-server')
    return stripServerSummaryTexts(summary)
  if ('profile' in summary && summary.profile === 'node-script')
    return stripScriptSummaryTexts(summary)
  // A Rust test history's recorded words are its question, saved title, test file, test name and capture reasons.
  if ('profile' in summary && summary.profile === 'rust-test')
    return {
      ...summary,
      ...stripRunSummaryTexts(summary),
      ...stripNamedTest(summary),
    }
  if (
    'profile' in summary &&
    (summary.profile === 'rust-bin' ||
      summary.profile === 'swift-test' ||
      summary.profile === 'bash-script' ||
      summary.profile === 'php-test')
  )
    return stripCommandSummaryTexts(summary)
  return 'testFile' in summary ? stripTestSummaryTexts(summary) : summary
}
