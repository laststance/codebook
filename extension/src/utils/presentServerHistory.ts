import type {
  BashScriptHistorySummary,
  BashScriptHistoryTypes,
} from '../bashScriptHistoryTypes'
import { NODE_SERVER_HISTORY_REASON_CODES } from '../constants'
import type { HistoryIndexOf } from '../historyStorageDescriptor'
import type {
  NodeScriptHistorySummary,
  NodeScriptHistoryTypes,
} from '../nodeScriptHistoryTypes'
import type {
  NodeServerHistorySummary,
  NodeServerHistoryTypes,
} from '../nodeServerHistoryTypes'
import type {
  PhpTestHistorySummary,
  PhpTestHistoryTypes,
} from '../phpTestHistoryTypes'
import type {
  RustBinHistorySummary,
  RustBinHistoryTypes,
} from '../rustBinHistoryTypes'
import type {
  RustTestHistorySummary,
  RustTestHistoryTypes,
} from '../rustTestHistoryTypes'
import type {
  SwiftTestHistorySummary,
  SwiftTestHistoryTypes,
} from '../swiftTestHistoryTypes'

import {
  adaptServerReplay,
  type ServerReplayPresentation,
} from './adaptServerReplay'
import { buildServerReplayModel } from './buildServerReplayModel'
import { wordNodeCaptureReason } from './wordNodeCaptureReason'

/** The profile whose words a node run replay's capture reasons are read in. */
type RunReplayProfile =
  | 'node-server'
  | 'node-script'
  | 'rust-test'
  | 'rust-bin'
  | 'swift-test'
  | 'bash-script'
  | 'php-test'

/** Words a stored capture reason for a node run replay's surfaces, by the one rule a test replay's reasons follow (controls and line breaks gone, one bounded line). */
function wordServerCaptureReason(
  reason: string,
  profile: RunReplayProfile = 'node-server',
): string {
  return wordNodeCaptureReason(reason, profile) ?? ''
}

/** What the capture-reason wording reads of a verified server or script history. */
type CaptureReasonHistory = {
  seal?: { reasons: readonly { text: string }[] }
  reason?: string
}

/**
 * Lists every reason a server history's capture is partial or interrupted, in the words of its replay: a seal's reasons uncut, else the reason the store gave an unsealed history.
 * @param history - The verified history.
 * @returns The reasons; empty for a complete capture.
 * @example serverCaptureReasons(history) // => ['No response was recorded: the history ended before the server answered.']
 */
function serverCaptureReasons(
  history: CaptureReasonHistory,
  summary: Pick<NodeServerHistorySummary, 'captureMissing'> | undefined,
  profile: RunReplayProfile = 'node-server',
): string[] {
  if (history.seal)
    return history.seal.reasons.map((reason) =>
      wordServerCaptureReason(reason.text, profile),
    )
  // An unsealed history carries the reason the store gave it and what the shared evaluator found in its verified prefix, such as a declared stop never reached.
  return [
    ...(history.reason
      ? [wordServerCaptureReason(history.reason, profile)]
      : []),
    ...(summary?.captureMissing ?? []).map((reason) =>
      wordServerCaptureReason(reason.text, profile),
    ),
  ]
}

/** The codes of the seal reasons that say the history was recorded with no response; the last one is given for one of several requests only. */
const NO_RESPONSE_REASON_CODES: ReadonlySet<string> = new Set([
  NODE_SERVER_HISTORY_REASON_CODES.noResponseRequestFailed,
  NODE_SERVER_HISTORY_REASON_CODES.noResponseStopped,
  NODE_SERVER_HISTORY_REASON_CODES.noResponseExited,
  NODE_SERVER_HISTORY_REASON_CODES.noResponseRunFailed,
  NODE_SERVER_HISTORY_REASON_CODES.requestNotSent,
])

/**
 * Picks the no-response reasons of a sealed history by their code, so a stop or write reason is never worded as why no response came.
 * @param history - The verified history.
 * @returns The first reason in the replay's words, and for a history of several requests each one by its request; nothing for an unsealed history or one whose seal holds no such reason.
 * @example noResponseReasonsOf(history).noResponseReason // => 'No response was recorded: the run was stopped before the server answered.'
 */
function noResponseReasonsOf(
  history: Pick<HistoryIndexOf<NodeServerHistoryTypes>, 'seal'>,
): Pick<ServerReplayPresentation, 'noResponseReason' | 'requestReasons'> {
  const reasons = (history.seal?.reasons ?? []).filter(({ code }) =>
    NO_RESPONSE_REASON_CODES.has(code),
  )
  const [first] = reasons
  if (!first) return {}
  const requestReasons = new Map(
    reasons.flatMap(({ params, text }) =>
      typeof params.request === 'number'
        ? [[params.request, wordServerCaptureReason(text)] as const]
        : [],
    ),
  )
  return {
    noResponseReason: wordServerCaptureReason(first.text),
    ...(requestReasons.size > 0 ? { requestReasons } : {}),
  }
}

/**
 * Reads a verified server history once into what the Study workspace presents: the replay model with its three verdicts, its test-shaped view for the shared selection path, and its capture reasons.
 * Called by the Study workspace when it opens a server replay.
 * @param history - The history the server store read, its source entries intact.
 * @param summary - The history's summary, for its learning verdict; absent when it could not be read.
 * @returns The presentation.
 * @example const replay = presentServerHistory(await store.read(studyId), await store.summarize(studyId))
 */
export function presentServerHistory(
  history: HistoryIndexOf<NodeServerHistoryTypes>,
  summary: NodeServerHistorySummary | undefined,
): ServerReplayPresentation {
  const model = buildServerReplayModel(history, {
    saved: history.seal !== undefined,
    captureComplete: history.seal?.capture === 'complete',
    learningCoverage: summary?.learningCoverage ?? 'none',
  })
  return adaptServerReplay(
    model,
    serverCaptureReasons(history, summary),
    noResponseReasonsOf(history),
  )
}

/**
 * Reads a verified script history once into what the Study workspace presents, through the same replay path a server history takes: the replay model with its three verdicts, its test-shaped view for the shared selection path, and its capture reasons in script words. A script has no response, so it has no no-response reason; its `end` entry is the moment that closes the replay.
 * Called by the Study workspace when it opens a script replay.
 * @param history - The history the script store read, its source entries intact.
 * @param summary - The history's summary, for its learning verdict; absent when it could not be read.
 * @returns The presentation.
 * @example const replay = presentScriptHistory(await store.read(studyId), await store.summarize(studyId))
 */
export function presentScriptHistory(
  history: HistoryIndexOf<NodeScriptHistoryTypes>,
  summary: NodeScriptHistorySummary | undefined,
): ServerReplayPresentation {
  return presentEndClosedHistory(history, summary)
}

/**
 * Reads a verified Rust test history once into what the Study workspace presents, through the same replay path a script history takes: the replay model with its three verdicts, its test-shaped view and its capture reasons in Rust test words. Its `end` entry, with libtest's verdict, is the moment that closes the replay; its `target` entry is no moment.
 * Called by the replay opening when it opens a Rust test replay.
 * @param history - The history the Rust test store read, its source entries intact.
 * @param summary - The history's summary, for its learning verdict; absent when it could not be read.
 * @returns The presentation.
 * @example const replay = presentRustTestHistory(await store.read(studyId), await store.summarize(studyId))
 */
export function presentRustTestHistory(
  history: HistoryIndexOf<RustTestHistoryTypes>,
  summary: RustTestHistorySummary | undefined,
): ServerReplayPresentation {
  return presentEndClosedHistory(history, summary)
}

/**
 * Reads a verified Rust binary history once into the replay presentation used by `StudyWorkspace`.
 * Called by `ReplayOpening` when opening a `rust-bin` replay.
 *
 * @param history - Verified `rust-bin` history read from `NodeHistoryStore`.
 * @param summary - Summary for learning coverage verdict, or `undefined`.
 * @returns Adapted replay presentation.
 * @example const replay = presentRustBinHistory(history, summary)
 */
export function presentRustBinHistory(
  history: HistoryIndexOf<RustBinHistoryTypes>,
  summary: RustBinHistorySummary | undefined,
): ServerReplayPresentation {
  return presentEndClosedHistory(history, summary)
}

/**
 * Reads a verified Swift test history once into the replay presentation used by `StudyWorkspace`.
 * Called by `ReplayOpening` when opening a `swift-test` replay.
 *
 * @param history - Verified `swift-test` history read from `NodeHistoryStore`.
 * @param summary - Summary for learning coverage verdict, or `undefined`.
 * @returns Adapted replay presentation.
 * @example const replay = presentSwiftTestHistory(history, summary)
 */
export function presentSwiftTestHistory(
  history: HistoryIndexOf<SwiftTestHistoryTypes>,
  summary: SwiftTestHistorySummary | undefined,
): ServerReplayPresentation {
  return presentEndClosedHistory(history, summary)
}

/**
 * Reads a verified Bash script history once into the replay presentation used by `StudyWorkspace`.
 * Called by `ReplayOpening` when opening a `bash-script` replay.
 *
 * @param history - Verified `bash-script` history read from `NodeHistoryStore`.
 * @param summary - Summary for learning coverage verdict, or `undefined`.
 * @returns Adapted replay presentation.
 * @example const replay = presentBashScriptHistory(history, summary)
 */
export function presentBashScriptHistory(
  history: HistoryIndexOf<BashScriptHistoryTypes>,
  summary: BashScriptHistorySummary | undefined,
): ServerReplayPresentation {
  return presentEndClosedHistory(history, summary)
}

/**
 * Reads a verified PHP test history once into the replay presentation used by `StudyWorkspace`.
 * Called by `ReplayOpening` when opening a `php-test` replay.
 *
 * @param history - Verified `php-test` history read from `NodeHistoryStore`.
 * @param summary - Summary for learning coverage verdict, or `undefined`.
 * @returns Adapted replay presentation.
 * @example const replay = presentPhpTestHistory(history, summary)
 */
export function presentPhpTestHistory(
  history: HistoryIndexOf<PhpTestHistoryTypes>,
  summary: PhpTestHistorySummary | undefined,
): ServerReplayPresentation {
  return presentEndClosedHistory(history, summary)
}

/**
 * Presents a history whose `end` closes its replay (a script's, a Rust test's or a Rust binary's): the model with its verdicts and every capture reason worded for its profile; such a run has no response, so it has no no-response reason.
 * Called by {@link presentScriptHistory}, {@link presentRustTestHistory}, {@link presentRustBinHistory}, {@link presentSwiftTestHistory}, {@link presentBashScriptHistory} and {@link presentPhpTestHistory}.
 * @param history - The verified history.
 * @param summary - Its summary, for the learning verdict.
 * @returns The presentation.
 * @example presentEndClosedHistory(history, summary).captureReasons // => ['Nothing was recorded at declared stop 2.']
 */
function presentEndClosedHistory(
  history:
    | HistoryIndexOf<NodeScriptHistoryTypes>
    | HistoryIndexOf<RustTestHistoryTypes>
    | HistoryIndexOf<RustBinHistoryTypes>
    | HistoryIndexOf<SwiftTestHistoryTypes>
    | HistoryIndexOf<BashScriptHistoryTypes>
    | HistoryIndexOf<PhpTestHistoryTypes>,
  summary:
    | NodeScriptHistorySummary
    | RustTestHistorySummary
    | RustBinHistorySummary
    | SwiftTestHistorySummary
    | BashScriptHistorySummary
    | PhpTestHistorySummary
    | undefined,
): ServerReplayPresentation {
  const model = buildServerReplayModel(history, {
    saved: history.seal !== undefined,
    captureComplete: history.seal?.capture === 'complete',
    learningCoverage: summary?.learningCoverage ?? 'none',
  })
  return adaptServerReplay(
    model,
    serverCaptureReasons(history, summary, history.header.profile),
  )
}
