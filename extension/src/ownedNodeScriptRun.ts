import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { BUN_SCRIPT_BOOTSTRAP } from './bunScriptBootstrapPath'
import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  BUN_SCOPES_NOT_SAVED_LIMITATION,
  NODE_SCRIPT_RUN_TIMEOUT_MS,
  NODE_SCRIPT_RUN_WORDS,
  NODE_SERVER_EXIT_SETTLE_MS,
  NODE_SERVER_STOP_DEADLINE_MS,
  REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  REPLAY_SCOPE_NOT_CAPTURED_TEXT,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
} from './constants'
import { StudyError } from './errors'
import { LibraryPackageCancelled, type LibraryPackage } from './libraryPackage'
import {
  NodeProcessRun,
  type NodeProcessRunDependencies,
  type OwnedNodeProcess,
} from './nodeProcessRun'
import { NODE_SCRIPT_MODAL_ARGS_PREVIEW_MAX_CHARS } from './nodeScriptArgsConstants'
import type { NodeScriptConfiguration } from './nodeScriptConfigSchemas'
import type { NodeScriptHistorySink } from './nodeScriptHistorySink'
import type {
  NodeScriptConfirmation,
  NodeScriptEndView,
  LibraryRunView,
  NodeScriptPrepareLimits,
  NodeScriptRuntime,
  NodeScriptState,
  NodeScriptView,
} from './nodeScriptRuntimeTypes'
import type {
  NodeServerStopCapture,
  NodeServerStopTarget,
} from './nodeServerDebugger'
import type {
  OutputTerminalEditor,
  OutputTerminalPlacement,
} from './nodeTestOutputTerminal'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { NodeServerCapture } from './runtime'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import { sha256 } from './runtimeSupport/utils/sha256'
import { bootstrapMaskForms } from './utils/bootstrapMaskForms'
import type { ProcessOutputEvent } from './utils/captureProcessOutput'
import { causeRootsFor } from './utils/causeRootsFor'
import { createLibraryBuildError } from './utils/createLibraryBuildError'
import {
  describeNodeScriptEnd,
  type NodeScriptEndCause,
} from './utils/describeNodeScriptEnd'
import {
  assertNodeScriptStopsInPackage,
  describeNodeScriptRefusal,
} from './utils/describeNodeScriptRefusal'
import { serverExitedError } from './utils/describeNodeServerRunFailure'
import {
  cutMaskedTextSafely,
  secretSafeTruncationSuffix,
} from './utils/formatMaskedBoundedText'
import { formatCliArgsForModal } from './utils/formatRustBinArgsForModal'
import { hideTrailingRootPrefix } from './utils/hideTrailingRootPrefix'
import type { NodeServerExit } from './utils/launchNodeServer'
import { libraryFactsView } from './utils/libraryFactsView'
import type { RepositoryPackageCopy } from './utils/listRepositoryPackageCopies'
import { maskLearnerSecretData } from './utils/maskLearnerSecretData'
import { maskRunSecrets } from './utils/maskRunSecrets'
import {
  createCliArgKnownValueMask,
  type CliArgKnownValueMask,
} from './utils/maskRustBinArgValues'
import { maskSavedDebugSnapshot } from './utils/maskSavedDebugSnapshot'
import { nodeOptionWords } from './utils/nodeOptionWords'
import { createNodeRunHistoryHooks } from './utils/nodeRunHistoryHooks'
import { ProcessOutputTerminalSlot } from './utils/openRunOutputTerminal'
import type { LibraryObservation } from './utils/readLibraryObservation'
import { repositoryPosixPath } from './utils/repositoryPosixPath'
import type {
  ResolvedNodeServerLaunch,
  resolveNodeServerLaunch,
} from './utils/resolveNodeServerLaunch'
import type { resolveNodeServerStops } from './utils/resolveNodeServerStops'
import { RunChangeListeners } from './utils/RunChangeListeners'
import { RunningTimeLimit } from './utils/runningTimeLimit'
import {
  createRootHider,
  hidePrivateRoots,
  type CauseRoots,
} from './utils/sanitizeCause'

/** What the editor's confirmation dialog names, so the learner decides on exactly this script. */
export type NodeScriptRunQuestion = {
  runId: string
  /** The script file, repository-relative to the package root. */
  entry: string
  /** The package folder the script runs in, repository-relative. */
  packageRoot: string
  /** Declared runtime loader (`tsx`, `node`, or `bun`) so the confirmation dialog names Bun explicitly when selected. */
  loader?: NodeScriptConfiguration['loader']
  /** The declared start options of Node in the words of the command ({@link nodeOptionWords}); absent for a run without them. */
  nodeOptions?: readonly string[]
  /** Complete, boundary-preserving, secret-redacted CLI arguments clause (`', N argument(s) [...]'`) from {@link formatCliArgsForModal}, omitted when no arguments are declared. */
  argsPreview?: string
  /** A run with `library`: what the dialog adds, because the build runs the project's own scripts before the script starts. */
  library?: {
    /** The library's package name (the declared folder while the name is unknown). */
    package: string
    /** The declared `library.packageRoot`. */
    packageRoot: string
    /** The repository's package manager name, as the dialog says `<pm> run build`. */
    packageManager: string
  }
}

/** What a run with `library` asks to have built and packed. */
type NodeScriptLibraryRequest = {
  configuration: NodeScriptConfiguration
  /** The Example's package folder, as a real path inside the repository. */
  examplePackageRoot: string
  /** Aborting it ends the build and pack (the run's stop or limit). */
  signal: AbortSignal
}

/** What a script run needs from outside beyond the process core: the shared resolvers and the learner's confirmation, injected so the whole run executes against fakes. */
export type NodeScriptRunDependencies = NodeProcessRunDependencies & {
  resolveLaunch: typeof resolveNodeServerLaunch
  resolveStops: typeof resolveNodeServerStops
  /**
   * Asks the learner in the editor to run the script once.
   * @returns `true` only when the learner chose to run it; `false` for Cancel or a dismissal. An answer that arrives after `signal` aborted is the asker's to ignore.
   */
  confirmRun(
    question: NodeScriptRunQuestion,
    signal: AbortSignal,
  ): Promise<boolean>
  /**
   * A run with `library` only: builds and packs the checked-out library into the run's private folder and prepares the resolve hook ({@link prepareLibraryPackage} with the run's private folder).
   * @throws `LIBRARY_BUILD_UNSUPPORTED` or `LIBRARY_BUILD_FAILED`; {@link LibraryPackageCancelled} when the stop ended the build and the sources are verified unchanged.
   */
  prepareLibrary?(request: NodeScriptLibraryRequest): Promise<LibraryPackage>
  /** A run with `library` only: the library's package name and the repository's package manager name, read best-effort for the dialog and the status line; `undefined` when either cannot be read. */
  describeLibrary?(
    declaredPackageRoot: string,
  ): Promise<{ package: string; packageManager: string } | undefined>
  /** A run without `library` only: the installed copies of the opened repository's own packages that the Example depends on, compared with the repository's `origin` remote; empty when it has none. */
  listPackageCopies?(
    examplePackageRoot: string,
    signal?: AbortSignal,
  ): Promise<RepositoryPackageCopy[]>
}

/** What {@link createOwnedNodeScriptRun} is given. */
type NodeScriptRunInput = {
  /** The opened repository's real root. */
  workspace: string
  configuration: NodeScriptConfiguration
  /** Journals the run's `node-server.*` events (the process core's journal). */
  record: (type: string, detail?: unknown) => unknown
  /** The article's text of every source the selected node cites. */
  citedSources: ConfiguredDescriptor['sources']
  /** The service's run id: named in the dialog, the debug session and the orphan record. */
  runId: string
  /** Where the run reports what a saved script replay records; absent when no history started or when started lazily through {@link onConfirmed}. */
  history?: NodeScriptHistorySink
  /** Optional lazy post-confirmation history starter called only after the learner clicks **Run once**, so Cancel / timeout / pre-confirmation refusal leaves zero `node-scripts.v1/` directory on disk. */
  onConfirmed?: () =>
    | Promise<NodeScriptHistorySink | undefined>
    | NodeScriptHistorySink
    | undefined
  /** The private roots hidden everywhere, frozen for this run. */
  privateRoots?: CauseRoots
  /** Where an unexpected failure points the chat to reconcile what the script did (the run's history resource). */
  traceUri?: string
  /** Optional editor presentation hook reserving the left editor column for live script output. */
  prepareOutputTerminalPlace?: (
    signal?: AbortSignal,
  ) => Promise<OutputTerminalPlacement>
  /** Native editor API paired with {@link prepareOutputTerminalPlace}; omitted in plain-Node tests. */
  outputTerminalEditor?: OutputTerminalEditor
  dependencies: NodeScriptRunDependencies
}

/** Selects the best known package label for a declared `node-script` library across preparation phases. */
function libraryPackageLabel(
  facts: LibraryPackage['facts'] | undefined,
  planPackage: string | undefined,
  packageRoot: string,
): string {
  return facts?.package ?? planPackage ?? packageRoot
}

/**
 * Words what the script was seen to load for the run resource: a complete observation reports every count; an incomplete one reports only a positive (counts are lower bounds) and an unreadable one none, so a missing file never reads as "not loaded".
 * @param seen - The observation, or `undefined` until it was read.
 * @param maskText - Run sanitizer applied to the runtime-observed `otherCopyPath` so CLI-arg-derived segments never surface in `view().library`.
 * @returns `observation` always, and the load facts the observation supports.
 * @example libraryObservationView(undefined, (text) => text) // => { observation: 'pending' }
 */
function libraryObservationView(
  seen: LibraryObservation | undefined,
  maskText: (text: string) => string,
): Pick<LibraryRunView, 'observation'> & Partial<LibraryRunView> {
  if (!seen) return { observation: 'pending' }
  const isComplete = seen.observation === 'complete'
  return {
    observation: seen.observation,
    ...(isComplete || seen.loaded
      ? { loaded: seen.loaded, loadCount: seen.loadCount }
      : {}),
    ...(isComplete || seen.otherCopyLoaded
      ? { publishedCopyLoaded: seen.otherCopyLoaded }
      : {}),
    ...(seen.otherCopyPath
      ? { publishedCopyPath: maskText(seen.otherCopyPath) }
      : {}),
  }
}

/** The pause holds, limits and failures that end a run by Codebook's own cause, and the core failures that are a script's own natural exit. */
const CORE_EXIT_CODE = 'SERVER_EXITED'
const CORE_PAUSE_HOLD_CODE = 'PAUSE_HOLD_EXPIRED'

/** Masks one optional string field when present. */
function maskOptionalText(
  value: string | undefined,
  maskText: (text: string) => string,
): string | undefined {
  return value === undefined ? undefined : maskText(value)
}

/**
 * Hides private roots recursively across string values while keeping object keys verbatim, normalizing macOS `/private/tmp` <-> `/tmp` symlink aliases ahead of CLI-argument secret masking.
 * Triggered when recording `node-script` event payloads in {@link OwnedNodeScriptRun} so object schema keys stay intact while string values are normalized.
 *
 * @param value - Structured value to normalize.
 * @param hideRoots - Private root hider for the run.
 * @returns Copy with string leaves normalized through `hideRoots` and object keys preserved.
 * @example
 * ```ts
 * hideRootsDeep({ '/repo/label': '/repo/scripts/run.mts' }, (t) => t.replace('/repo', '<workspace>'))
 * // => { '/repo/label': '<workspace>/scripts/run.mts' }
 * ```
 */
function hideRootsDeep(
  value: unknown,
  hideRoots: (text: string) => string,
): unknown {
  if (typeof value === 'string') return hideRoots(value)
  if (Array.isArray(value))
    return value.map((entry) => hideRootsDeep(entry, hideRoots))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      hideRootsDeep(entry, hideRoots),
    ]),
  )
}

/**
 * Masks sensitive CLI argument values in one debugger frame while preserving verified `source.name` and SHA-256-sealed `source.text` so 1-char arguments never desync recorded source identities.
 *
 * @param frame - Captured replay stack frame.
 * @param maskBoundedText - Bounded snapshot-field masker (already limited to {@link REPLAY_DEBUG_TEXT_LIMIT_CHARS}).
 * @returns Frame copy with runtime strings masked, bounded, and source identity intact.
 */
function maskSnapshotFrame(
  frame: ReplayDebugSnapshot['frames'][number],
  maskBoundedText: (text: string) => string,
): ReplayDebugSnapshot['frames'][number] {
  return {
    ...frame,
    name: maskBoundedText(frame.name),
    ...(frame.sourceUnavailable === undefined
      ? {}
      : { sourceUnavailable: maskBoundedText(frame.sourceUnavailable) }),
    ...(frame.recordedLocation
      ? {
          recordedLocation: {
            name: maskBoundedText(frame.recordedLocation.name),
            ...(frame.recordedLocation.path === undefined
              ? {}
              : { path: maskBoundedText(frame.recordedLocation.path) }),
          },
        }
      : {}),
    ...(frame.unavailable === undefined
      ? {}
      : { unavailable: maskBoundedText(frame.unavailable) }),
    scopes: frame.scopes.map((scope) => ({
      ...scope,
      name: maskBoundedText(scope.name),
      ...(scope.unavailable === undefined
        ? {}
        : {
            // Preserve Codebook's static policy sentinel verbatim so CLI args never break `isPresentableServerStop`.
            unavailable:
              scope.unavailable === REPLAY_SCOPE_NOT_CAPTURED_TEXT
                ? scope.unavailable
                : maskBoundedText(scope.unavailable),
          }),
    })),
  }
}

/**
 * Classifies secret variable names, sibling records, and `process.env` aliases via {@link maskSavedDebugSnapshot} BEFORE masking sensitive CLI argument values across every frame, scope, nested variable, and limitation of a {@link ReplayDebugSnapshot}, preserving verified source text and paths and bounding every masked text field to {@link REPLAY_DEBUG_TEXT_LIMIT_CHARS} with a secret-safe truncation suffix.
 * Triggered on every captured debugger stop in {@link OwnedNodeScriptRun} before handing the snapshot to `view()` or the durable history sink.
 *
 * @param snapshot - Captured debugger snapshot.
 * @param maskText - Root-hiding and CLI-argument masker.
 * @param roots - Frozen private roots for hiding root fragments left at a truncation boundary.
 * @returns Classified, masked, and length-bounded snapshot copy.
 * @example
 * ```ts
 * // Masks runtime variable values (`"secret-1"`) while keeping SHA-256-verified `frame.source` intact:
 * maskReplaySnapshotText(snapshot, (t) => t.replace('secret-1', '[masked]'), roots)
 * // => { ...snapshot, frames: [{ ...frame, source: frame.source }], variables: [{ name: 'arg', value: '[masked]' }] }
 * ```
 */
function maskReplaySnapshotText(
  snapshot: ReplayDebugSnapshot,
  maskText: (text: string) => string,
  roots: CauseRoots,
): ReplayDebugSnapshot {
  // Run saved-snapshot variable classification on raw unmasked names BEFORE CLI-argument masking can rewrite identifiers such as `AWS_ACCOUNT_ID` or `accessToken`.
  const redactedSnapshot = maskSavedDebugSnapshot(snapshot)
  const suffix = secretSafeTruncationSuffix(maskText)
  const maskBoundedText = (text: string): string => {
    const masked = maskText(hideTrailingRootPrefix(text, roots))
    return masked.length <= REPLAY_DEBUG_TEXT_LIMIT_CHARS
      ? masked
      : cutMaskedTextSafely(
          masked,
          REPLAY_DEBUG_TEXT_LIMIT_CHARS,
          suffix,
          maskText,
        )
  }
  return {
    ...redactedSnapshot,
    frames: redactedSnapshot.frames.map((frame) =>
      maskSnapshotFrame(frame, maskBoundedText),
    ),
    variables: redactedSnapshot.variables.map((variable) => ({
      ...variable,
      name: maskBoundedText(variable.name),
      value: maskBoundedText(variable.value),
      ...(variable.type === undefined
        ? {}
        : { type: maskBoundedText(variable.type) }),
      ...(variable.unavailable === undefined
        ? {}
        : { unavailable: maskBoundedText(variable.unavailable) }),
    })),
    limitations: redactedSnapshot.limitations.map((limitation) =>
      limitation === BUN_SCOPES_NOT_SAVED_LIMITATION
        ? limitation
        : maskBoundedText(limitation),
    ),
  }
}

/** Masks sensitive CLI argument values across one debugger stop capture before forwarding to `events.jsonl`, keeping declared `unavailable` inspection paths unmasked. */
function maskStopCaptureText(
  read: NodeServerStopCapture,
  maskText: (text: string) => string,
  roots: CauseRoots,
): NodeServerStopCapture {
  return {
    ...read,
    facts: read.facts.map((fact) => ({
      ...fact,
      display: maskText(fact.display),
    })),
    ...(read.frameName === undefined
      ? {}
      : { frameName: maskText(read.frameName) }),
    snapshot: maskReplaySnapshotText(read.snapshot, maskText, roots),
  }
}

/** Masks sensitive CLI argument values across one live `view().captures` entry while preserving verified `path`, `sourceHash`, and declared `unavailable` inspection metadata. */
function maskCaptureViewText(
  capture: NodeServerCapture,
  argMask: CliArgKnownValueMask,
  hideRoots: (text: string) => string,
  roots: CauseRoots,
): NodeServerCapture {
  const maskText = (text: string): string => argMask.maskText(hideRoots(text))
  return {
    ...capture,
    facts: Object.fromEntries(
      Object.entries(capture.facts).map(([key, value]) => [
        key,
        typeof value === 'string'
          ? maskText(value)
          : maskLearnerSecretData(
              hideRootsDeep(value, hideRoots),
              argMask.values,
            ),
      ]),
    ),
    ...(capture.snapshot
      ? { snapshot: maskReplaySnapshotText(capture.snapshot, maskText, roots) }
      : {}),
  }
}

/** Structured protocol metadata keys in `StudyError.details` that carry fixed enums, URIs, or limits rather than runtime script text and must stay intact even on 1-char CLI arguments. */
const PRESERVED_ERROR_DETAIL_KEYS = new Set([
  'sideEffects',
  'confirmation',
  'reason',
  'trace',
  'cleanup',
  'maxChars',
])

/** Free-text runtime fields per `node-server.*` journal event type that may carry echoed CLI argument text; all structured protocol and launch fields stay verbatim even on 1-char CLI arguments. */
const MASKED_EVENT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'node-server.failure': ['cause'],
  'node-server.resume-refused': ['cause'],
  'node-server.orphan-record-kept': ['cause'],
  'node-server.output-surface-unavailable': ['cause'],
  'node-server.debugger-error': ['message'],
  'node-server.learner-paused': ['reason', 'path'],
  'node-server.output': ['text'],
}

/** Masks non-protocol fields of `StudyError.details` after hiding private roots, preserving structured protocol keys (`sideEffects`, `confirmation`, `reason`, `trace`, `cleanup`, `maxChars`). */
function maskErrorDetails(
  details: Record<string, unknown>,
  argMask: CliArgKnownValueMask,
  hideRoots: (text: string) => string,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(details).map(([key, value]) => {
      if (PRESERVED_ERROR_DETAIL_KEYS.has(key)) return [key, value]
      if (typeof value === 'string')
        return [key, argMask.maskText(hideRoots(value))]
      return [
        key,
        maskLearnerSecretData(hideRootsDeep(value, hideRoots), argMask.values),
      ]
    }),
  )
}

/** Masks only free-text runtime fields of a `node-server.*` journal event after hiding private roots so macOS symlink aliases normalize before CLI arg matching while structured protocol fields stay verbatim; repository-backed `path` fields keep their spelling against 1-char CLI args (synthetic `sourceURL` paths are already masked by the debugger) while still stripping fixed Bun secrets. */
function maskEventDetailWithArgs(
  type: string,
  detail: unknown,
  argMask: CliArgKnownValueMask,
  hideRoots: (text: string) => string,
  fixedMask: (text: string) => string,
): unknown {
  const fields = MASKED_EVENT_FIELDS[type]
  if (!fields || typeof detail !== 'object' || detail === null) return detail
  const next: Record<string, unknown> = {
    ...(detail as Record<string, unknown>),
  }
  for (const field of fields) {
    const value = next[field]
    if (typeof value === 'string') {
      next[field] =
        field === 'path'
          ? fixedMask(hideRoots(value))
          : argMask.maskText(hideRoots(value))
    } else if (value !== undefined) {
      next[field] = maskLearnerSecretData(
        hideRootsDeep(value, hideRoots),
        argMask.values,
      )
    }
  }
  return next
}

/** Masks sensitive CLI argument values in a post-spawn {@link StudyError}'s message, causeDetail, and non-protocol details after hiding private roots without altering error codes or structured protocol keys. */
function maskStudyErrorWithArgs(
  error: StudyError,
  argMask: CliArgKnownValueMask,
  hideRoots: (text: string) => string,
): StudyError {
  const maskText = (text: string): string => argMask.maskText(hideRoots(text))
  const maskedMessage = maskText(error.message)
  const maskedCause = maskOptionalText(error.causeDetail, maskText)
  const maskedDetails = error.details
    ? maskErrorDetails(error.details, argMask, hideRoots)
    : undefined
  return new StudyError(
    error.code,
    maskedMessage,
    maskedCause,
    error.recoveryOverride,
    error.cause,
    maskedDetails,
  )
}

/**
 * The node-script run the service drives: it checks the script's source, asks the learner to confirm one run, launches the repository's script under the debugger, arms the declared stops, captures their hits and ends with the script's own exit, a limit Codebook enforces or `codebook_stop`.
 * The process, its pauses and its stop belong to the composition core ({@link NodeProcessRun}); this class keeps the confirmation, the time limits and the end report.
 * Created by {@link createOwnedNodeScriptRun}.
 */
class OwnedNodeScriptRun implements NodeScriptRuntime {
  readonly id: string
  private readonly listeners = new RunChangeListeners()
  private readonly runningTime: RunningTimeLimit
  private readonly core: NodeProcessRun
  private readonly confirmAbort = new AbortController()
  /** Private-root hider alone, used for confirmation modal previews where non-secret positional args must stay readable to the learner. */
  private readonly privateRootHider: (text: string) => string
  /** Pre-spawn CLI argument mask (present ONLY when CLI `args` are declared so zero-arg runs never incur `knownValues` 1-second output buffering). */
  private readonly argMask?: CliArgKnownValueMask
  /** Synchronous text masker covering both CLI `args` (when present) and fixed Bun secret forms (`bunScriptHoldToken` + all `BUN_SCRIPT_BOOTSTRAP` spellings) for views, captures, errors, and events. */
  private readonly textMask?: CliArgKnownValueMask
  /** Fixed Bun secret forms masked even on repository-backed paths (`heldPause.path` / `node-server.learner-paused.path`). */
  private readonly fixedSecretValues: ReadonlySet<string>
  /** Per-run 32-lowercase-hex hold token for `loader: "bun"` runs; undefined for Node/tsx runs. */
  private readonly bunScriptHoldToken?: string
  /** True once a `loader: "bun"` pre-entry hold release has been dispatched, tracked separately from `core.snapshot().prepared`. */
  private holdReleased = false
  /** True only while a post-hold / post-release natural process exit may end the run cleanly rather than failing preparation. */
  private naturalExitEligible = false
  /** True while `runningTime` is held during the Bun entry-gate arming pause so arming overhead does not consume the 60 s execution budget. */
  private gateClockHeld = false
  /** Guards against starting `runningTime` twice when Bun starts it on hold release and `beforeRelease` runs later at the gate. */
  private runningTimeStarted = false
  /** Post-confirmation resolved stops kept for combined package containment and pre-release revalidation. */
  private preparedStops?: NodeServerStopTarget[]
  /** Post-confirmation resolved launch kept for combined package containment and pre-release revalidation. */
  private preparedLaunch?: ResolvedNodeServerLaunch
  /** SHA-256 of the resolved entry file on disk at initial launch resolution (undefined only for virtual test paths without disk files). */
  private initialEntryDiskHash?: string
  /** Set once `watchExit`'s output-close/settle race finished so `afterRelease` triggers teardown if Bun exited during preparation. */
  private exitSettledForStop = false
  /** Active durable history sink, either supplied eagerly or opened lazily via `onConfirmed` after learner consent. */
  private activeHistory?: NodeScriptHistorySink
  /** Complete redacted CLI argument preview clause formatted before learner confirmation. */
  private argsPreview = ''
  private confirmation?: NodeScriptConfirmation
  private cause?: NodeScriptEndCause
  /** The process's own exit event, once it fired. */
  private exit?: NodeServerExit
  private end?: NodeScriptEndView
  /** Whether the debugger's ownership window was already closed at the run's end. */
  private didCloseWindow = false
  private cancelRunDeadline?: () => void
  private cancelSettle?: () => void
  private cancelExitDeadline?: () => void
  // ---- the library route (a run with `library` only)
  /** The library's name and the package manager's name, read for the dialog and the status line. */
  private libraryPlan?: { package: string; packageManager: string }
  /** The Example's package folder as a real path, once the source checks resolved it. */
  private examplePackageRoot?: string
  /** True while the library is built and packed. */
  private building = false
  /** The built and packed library, once the build handed it over; the run releases its private folder. */
  private libraryPackage?: LibraryPackage
  /** Whether `library.prepared` was reported to the history. */
  private preparedReported = false
  /** Settles (never rejects) when the build ended, however it ended. */
  private buildSettled?: Promise<void>
  /** Rejects the wait for the build, so a stop whose bound passed does not hold the preparation. */
  private abandonBuild?: (error: unknown) => void
  private wasBuildAbandoned = false
  private readonly buildAbort = new AbortController()
  /** The pending wait of the first stop that found the build under way; a later stop joins it. */
  private buildStopWait?: Promise<void>
  /** When the first stop was asked, on the run's clock; the folder removal waits for what is left of the stop bound. */
  private stopAskedAt?: number
  private libraryObservation?: LibraryObservation
  private libraryCleanup?: 'removed' | 'pending'
  /** The ending of a run with `library`: the observation, the history's end and the folder removal, in that order. */
  private libraryEnding?: Promise<void>
  /** True once the ending finished its steps (the end reported, or none for a failure); the state reads `stopping` until then. */
  private libraryEnded = false
  /** Aborted by a stop or a limit: ends the installed-copy scan. */
  private readonly disclosureAbort = new AbortController()
  private libraryRelease?: Promise<void>
  /** A run without `library`: the installed copies of the repository's own packages the Example loads. */
  private packageCopies?: RepositoryPackageCopy[]
  /** Optional read-only editor-area terminal showing live script output in the left column. */
  private readonly outputTerminal = new ProcessOutputTerminalSlot()
  /** Shared bounded terminal-close wait latched once `core.stop()` succeeds so repeat `stop()` calls do not wait another full deadline. */
  private stopTerminalClose?: Promise<void>

  constructor(private readonly input: NodeScriptRunInput) {
    this.id = input.runId
    this.activeHistory = input.history
    const roots = input.privateRoots ?? causeRootsFor([], input.workspace)
    this.privateRootHider = createRootHider(roots)
    const isBunScript = input.configuration.loader === 'bun'
    this.bunScriptHoldToken = isBunScript
      ? randomBytes(16).toString('hex')
      : undefined
    // Keep `argMask` (which enables `knownValues` 1-second output buffering) strictly for runs with CLI `args`, so zero-arg Bun runs preserve immediate output ordering across pauses while `launchNodeServer`'s streaming `fixedValues` and `textMask` still mask the hold token and all bootstrap forms everywhere.
    this.argMask = createCliArgKnownValueMask(
      this.privateRootHider,
      input.configuration.args ?? [],
      input.workspace,
      (bytes) => this.recordFromCore('node-server.output-withheld', { bytes }),
    )
    this.fixedSecretValues = new Set(
      this.bunScriptHoldToken
        ? [
            this.bunScriptHoldToken,
            ...bootstrapMaskForms(
              BUN_SCRIPT_BOOTSTRAP,
              input.workspace,
              undefined,
              this.privateRootHider,
            ),
          ]
        : [],
    )
    this.textMask = this.buildStructuredTextMask()
    const { clock } = input.dependencies
    this.runningTime = new RunningTimeLimit(
      NODE_SCRIPT_RUN_TIMEOUT_MS,
      clock,
      () => this.endWithLimit('running-time'),
    )
    // Forward lazily through `this.activeHistory` so post-confirmation `onConfirmed` sinks receive stops and capture-budget notices.
    const historyHooks = createNodeRunHistoryHooks({
      stop: (elapsedMs, pause, generation, read) =>
        this.activeHistory?.stop(elapsedMs, pause, generation, read),
      markCaptureBudgetExhausted: () =>
        this.activeHistory?.markCaptureBudgetExhausted(),
    })
    this.core = new NodeProcessRun({
      workspace: input.workspace,
      runId: input.runId,
      record: (type, detail) => this.recordFromCore(type, detail),
      citedSources: input.citedSources,
      declaredPort: 0,
      words: NODE_SCRIPT_RUN_WORDS,
      privateRoots: input.privateRoots,
      dependencies: input.dependencies,
      notify: () => this.onCoreChange(),
      ...(this.argMask ? { knownValues: this.argMask.knownValues } : {}),
      ...(this.textMask
        ? {
            // Normalize private roots BEFORE masking so truncation at 4,096 chars or failure cause limits never leaks a partial secret prefix.
            maskKnownText: (text: string) => this.maskArgText(text),
          }
        : {}),
      ...(this.bunScriptHoldToken
        ? {
            bunScriptHoldToken: this.bunScriptHoldToken,
            dropInspectorLines: true,
          }
        : {}),
      options: {
        confirmEverySignalAfterNaturalExit: true,
        killFirstUnlessReleased: true,
        ...(isBunScript ? { bunScriptEntryGate: true } : {}),
      },
      hooks: {
        // Once the process exited its group is cleaned up by the detach path; before, every stop kills first.
        inWindow: () => this.exit === undefined,
        holdLimits: () => this.runningTime.hold(),
        releaseLimits: () => this.runningTime.release(),
        onStopAdmitted: () => this.cancelTimers(),
        onProcessOutput: (event) => this.onScriptOutput(event),
        ...historyHooks,
        onStopCaptured: (elapsedMs, pause, generation, read) => {
          historyHooks.onStopCaptured?.(
            elapsedMs,
            pause,
            generation,
            this.maskStopCapture(read),
          )
          // The stop's verdict is in the stop ledger: the script's next stop is Codebook's again only after the run itself continues, so a learner's own Continue hands the keyboard back.
          this.setRequestWindow(false)
        },
        onDebuggerSessionEnded: () => this.boundExitAfterSession(),
        onStopped: () => this.outputTerminal.close(),
      },
    })
  }

  /** Builds the synchronous masker for views, captures, errors, and events combining CLI args (if any) and fixed Bun secret forms without activating 1-second output buffering. */
  private buildStructuredTextMask(): CliArgKnownValueMask | undefined {
    if (!this.argMask && this.fixedSecretValues.size === 0) return undefined
    const combinedValues = new Set<string>([
      ...(this.argMask?.values ?? []),
      ...this.fixedSecretValues,
    ])
    const maskText = (text: string): string => {
      const afterFixed =
        this.fixedSecretValues.size > 0
          ? maskRunSecrets(text, this.fixedSecretValues)
          : text
      return this.argMask ? this.argMask.maskText(afterFixed) : afterFixed
    }
    return {
      values: combinedValues,
      knownValues: this.argMask?.knownValues ?? {
        mask: maskText,
        holdback: () => 0,
        onWithheld: () => undefined,
      },
      maskText,
    }
  }

  /** Masks fixed Bun secrets only (token and bootstrap spellings), leaving ordinary repository paths readable. */
  private maskFixedText(text: string): string {
    return this.fixedSecretValues.size > 0
      ? maskRunSecrets(text, this.fixedSecretValues)
      : text
  }

  /** Hides private roots first and masks sensitive CLI argument and Bun hold/bootstrap values in a string when the run carries any. */
  private maskArgText(text: string): string {
    return this.textMask
      ? this.textMask.maskText(this.privateRootHider(text))
      : text
  }

  /** Masks sensitive CLI argument and Bun hold/bootstrap values across a stop capture before forwarding to `events.jsonl`. */
  private maskStopCapture(read: NodeServerStopCapture): NodeServerStopCapture {
    return this.textMask
      ? maskStopCaptureText(
          read,
          (text) => this.maskArgText(text),
          this.core.privateRoots(),
        )
      : read
  }

  /** Masks sensitive CLI argument and Bun hold/bootstrap values in a {@link StudyError} when the run carries any. */
  private maskStudyError(error: StudyError): StudyError {
    return this.textMask
      ? maskStudyErrorWithArgs(error, this.textMask, this.privateRootHider)
      : error
  }

  /** Masks sensitive CLI argument and Bun hold/bootstrap values in free-text runtime fields of journal event details (`eventsUri`) while keeping structured protocol fields intact. */
  private maskEventDetail(type: string, detail: unknown): unknown {
    if (!this.textMask || detail === undefined) return detail
    return maskEventDetailWithArgs(
      type,
      detail,
      this.textMask,
      this.privateRootHider,
      (text) => this.maskFixedText(text),
    )
  }

  private get dependencies(): NodeScriptRunDependencies {
    return this.input.dependencies
  }

  onDidChange(listener: () => void): { dispose(): void } {
    return this.listeners.add(listener)
  }

  private notify(): void {
    this.listeners.notify()
  }

  /** Whether the entry release was sent: only from then on is the script fully prepared and running. */
  private get released(): boolean {
    return this.core.snapshot().prepared
  }

  /** Whether repository code execution has started (Node/tsx entry released or Bun pre-entry hold released). */
  private get executionStarted(): boolean {
    return this.released || this.holdReleased
  }

  /** Whether a process exit right now represents a genuine natural exit (not a pre-release crash or a failure while paused at the Bun entry gate). */
  private get canExitNaturally(): boolean {
    return this.executionStarted && this.naturalExitEligible
  }

  /** Starts the executable-time limit once across Bun hold release and gate/entry release. */
  private startRunningTimeOnce(): void {
    if (this.runningTimeStarted) return
    this.runningTimeStarted = true
    this.runningTime.start()
  }

  /** Releases the gate-pause hold on `runningTime` if active so execution time resumes once the gate settles. */
  private releaseGateClockHold(): void {
    if (!this.gateClockHeld) return
    this.gateClockHeld = false
    this.runningTime.release()
  }

  /** Journals the core's events, except (while eligible for natural exit) the failure that is only the script's own exit, which is an end and not a failure. */
  private recordFromCore(type: string, detail?: unknown): void {
    if (
      this.canExitNaturally &&
      type === 'node-server.failure' &&
      typeof detail === 'object' &&
      detail !== null &&
      'code' in detail &&
      detail.code === CORE_EXIT_CODE
    )
      return
    this.input.record(type, this.maskEventDetail(type, detail))
  }

  /** The core changed: once its stop completed the run's end is known and reported. */
  private onCoreChange(): void {
    this.finalizeIfStopped()
    this.notify()
  }

  elapsedSinceLaunchMs(): number {
    return this.core.elapsedSinceLaunchMs()
  }

  // ---------------------------------------------------------------- view

  /**
   * Derives the state from what happened: the end first, then a stop under way, then a pause, then the preparation steps.
   * @returns The run's state word.
   * @example this.currentState() // => 'paused' while a declared stop is held
   */
  private currentState(): NodeScriptState {
    const snapshot = this.core.snapshot()
    // A library run whose process tree ended still reads its observation and ends its history.
    if (this.libraryEnding && !this.libraryEnded) return 'stopping'
    if (snapshot.lifecycle === 'stopped')
      return this.end && this.end.kind !== 'stopped' ? 'ended' : 'stopped'
    if (snapshot.lifecycle === 'stopping' || this.visibleFailure())
      return 'stopping'
    if (snapshot.pause || snapshot.heldPause) return 'paused'
    if (snapshot.prepared) return 'running'
    // The build is under way; a stop waiting for it reads stopping.
    if (this.building) return this.buildStopWait ? 'stopping' : 'building'
    return this.confirmation === 'awaiting-learner' ? 'confirming' : 'preparing'
  }

  /** The core's failure unless it is only the script's exit or a pause hold, which end the run as its `end`. */
  private visibleFailure(): StudyError | undefined {
    const failure = this.core.runFailure
    if (!failure) return undefined
    // A process that exited before execution started (or during Bun gate arming) is a failure, not an end.
    if (
      (failure.code === CORE_EXIT_CODE && this.canExitNaturally) ||
      failure.code === CORE_PAUSE_HOLD_CODE
    )
      return undefined
    return this.maskStudyError(this.withUnknownSideEffects(failure))
  }

  /** A failure after the spawn: side effects are unknown, recovery never claims nothing spawned, and the chat is pointed to the trace to reconcile from. */
  private withUnknownSideEffects(failure: StudyError): StudyError {
    const launched = this.core.launched !== undefined
    if (
      failure.details?.sideEffects &&
      (!launched || failure.details.sideEffects !== 'none')
    )
      return failure
    const recoveryOverride =
      launched &&
      failure.details?.sideEffects === 'none' &&
      failure.recoveryOverride === undefined
        ? 'The script process had already been spawned and was stopped; side effects are unknown. Inspect details.trace and check repository/external state before starting another run.'
        : failure.recoveryOverride
    return new StudyError(
      failure.code,
      failure.message,
      failure.causeDetail,
      recoveryOverride,
      failure,
      {
        ...failure.details,
        sideEffects: 'unknown',
        ...(this.input.traceUri ? { trace: this.input.traceUri } : {}),
      },
    )
  }

  view(): NodeScriptView {
    const snapshot = this.core.snapshot()
    const captures = this.textMask
      ? snapshot.captures.map((capture) =>
          maskCaptureViewText(
            capture,
            this.textMask!,
            this.privateRootHider,
            this.core.privateRoots(),
          ),
        )
      : snapshot.captures
    const heldPause =
      snapshot.heldPause && this.textMask
        ? {
            ...snapshot.heldPause,
            reason: this.maskArgText(snapshot.heldPause.reason),
            ...(snapshot.heldPause.path === undefined
              ? {}
              : {
                  // Synthetic `sourceURL` paths are already masked by the debugger; preserve workspace-backed repository paths (cited or uncited) against 1-char CLI args while stripping fixed Bun secrets.
                  path: this.maskFixedText(
                    this.privateRootHider(snapshot.heldPause.path),
                  ),
                }),
          }
        : snapshot.heldPause
    return {
      state: this.currentState(),
      confirmation: this.confirmation,
      pid: snapshot.pid,
      stops: snapshot.stops,
      stopsReached: snapshot.stopsReached,
      pauseGeneration: snapshot.pauseGeneration,
      pause: snapshot.pause,
      heldPause,
      captures,
      captureBudgetExhausted: snapshot.captureBudgetExhausted,
      runFailure: this.visibleFailure(),
      failedStops: snapshot.failedStops,
      end: this.end,
      ...(this.input.configuration.library
        ? { library: this.libraryView() }
        : {}),
      ...(this.packageCopies
        ? { repositoryPackageCopies: this.packageCopies }
        : {}),
    }
  }

  /**
   * Says what the run knows of its declared library: the identity, the build facts once built and packed, what the script was seen to load once the observation was read, and the folder's removal.
   * An observation that is `incomplete` reports only a positive (a load or another copy seen), with counts that are lower bounds; an `unreadable` one reports none, so a missing file never reads as "not loaded".
   * @returns The library view, or `undefined` for a run without `library`.
   * @example this.libraryView()?.observation // => 'pending' while the script runs
   */
  private libraryView(): LibraryRunView | undefined {
    const declared = this.input.configuration.library
    if (!declared) return undefined
    const facts = this.preparedReported ? this.libraryPackage?.facts : undefined
    return {
      package: libraryPackageLabel(
        facts,
        this.libraryPlan?.package,
        declared.packageRoot,
      ),
      packageRoot: declared.packageRoot,
      prepared: facts !== undefined,
      ...(facts ? libraryFactsView(facts) : {}),
      ...libraryObservationView(this.libraryObservation, (text) =>
        this.maskArgText(text),
      ),
      ...(this.libraryCleanup ? { cleanup: this.libraryCleanup } : {}),
    }
  }

  // ---------------------------------------------------------------- preparation

  async prepare(limits: NodeScriptPrepareLimits = {}): Promise<void> {
    // The service's absolute deadline can only shorten the run's own limit.
    this.cancelRunDeadline = this.dependencies.clock.set(
      () => this.endWithLimit('run-deadline'),
      Math.min(REPOSITORY_RUN_TIMEOUT_MS, limits.runTimeoutMs ?? Infinity),
    )
    try {
      await this.checkSource()
      await this.askLearner()
      this.assertStillLive()
      await this.openConfirmedHistory()
      // After the confirmation: a declined or stopped run reads nothing from the installed dependencies.
      await this.discloseInstalledCopies()
      this.assertStillLive()
      await this.buildLibrary()
      await this.core.prepare({
        resolveStops: async () => {
          const stops = await this.resolveStops()
          this.preparedStops = stops
          return stops
        },
        resolveLaunch: async () => {
          const launch = await this.resolveLaunch()
          this.preparedLaunch = launch
          // Only Bun runs revalidate the entry file's disk hash across the entry-gate phase.
          this.initialEntryDiskHash =
            launch.loader.kind === 'bun'
              ? await readFile(launch.entry)
                  .then(sha256)
                  .catch(() => undefined)
              : undefined
          return launch
        },
        beforeLaunch: async (signal) => {
          // Revalidate combined package containment and node_modules exclusion against the post-confirmation launch and stops.
          if (this.preparedLaunch && this.preparedStops)
            assertNodeScriptStopsInPackage(
              this.input.workspace,
              this.preparedLaunch,
              this.preparedStops,
            )
          await this.openOutputTerminal(signal)
          signal.throwIfAborted()
        },
        afterLaunch: (process) => this.watchExit(process),
        onHoldReleaseDispatched: () => {
          this.holdReleased = true
          this.naturalExitEligible = true
          this.startRunningTimeOnce()
        },
        onGatePaused: () => {
          // Once paused at the entry gate, suspend the 60 s running-time clock and treat any exit before `beforeRelease()` as a preparation failure.
          this.naturalExitEligible = false
          if (!this.gateClockHeld) {
            this.gateClockHeld = true
            this.runningTime.hold()
          }
        },
        onHoldReleaseNotExecuted: () => {
          this.holdReleased = false
          this.naturalExitEligible = false
        },
        revalidateBeforeRelease: async (signal) => {
          signal.throwIfAborted()
          await this.revalidatePreparedSources(signal)
        },
        // A stop on the entry's first statement is captured, not taken as a start hit.
        beforeRelease: () => {
          this.naturalExitEligible = true
          this.core.markPrepared()
          this.startRunningTimeOnce()
          this.releaseGateClockHold()
          // Everything the script does from here on is chat-driven: a declared stop is Codebook's, so the chat keeps its focus.
          this.core.requireDebugger().setRequestWindow(true)
        },
        afterRelease: async () => {
          if (this.exitSettledForStop && this.canExitNaturally)
            void this.core.stop().catch(() => undefined)
        },
      })
    } catch (error) {
      // A script that finished by itself while releasing (or after Bun hold release) ended naturally; an explicit stop, limit, or preparation failure stays a rejection.
      if (
        this.canExitNaturally &&
        this.exit !== undefined &&
        this.cause === undefined &&
        !this.visibleFailure()
      )
        return
      this.cancelTimers()
      await this.closeOutputTerminalAfterPrepareFailure()
      // A library built for a script that never started is removed with the failure.
      if (!this.core.launched) await this.releaseLibrary()
      throw this.normalizePrepareFailure(error)
    }
  }

  /** Opens durable script history lazily only after explicit learner consent when `onConfirmed` is wired, so Cancel / timeout / pre-confirmation refusal creates zero `node-scripts.v1/` folder on disk. */
  private async openConfirmedHistory(): Promise<void> {
    if (!this.input.onConfirmed) return
    const sink = await this.input.onConfirmed()
    this.assertStillLive()
    this.activeHistory = sink
  }

  /** Marks post-spawn preparation failures as `sideEffects: unknown` and masks sensitive CLI arguments before rejecting `prepare()`; pre-spawn refusals never echo raw arguments and stay verbatim. */
  private normalizePrepareFailure(error: unknown): unknown {
    if (!this.core.launched) return error
    const finalError = this.afterSpawn(error)
    return finalError instanceof StudyError
      ? this.maskStudyError(finalError)
      : finalError
  }

  /** Remaining milliseconds of {@link NODE_SERVER_STOP_DEADLINE_MS} from `startedAtMs`, clamped at `0`. */
  private remainingStopBudgetMs(startedAtMs: number): number {
    return Math.max(
      0,
      NODE_SERVER_STOP_DEADLINE_MS -
        (this.dependencies.clock.now() - startedAtMs),
    )
  }

  /** Closes the output terminal when preparation fails: fire-and-forget once `stop()` has been requested (which bounds the wait), otherwise bounded by {@link NODE_SERVER_STOP_DEADLINE_MS}. */
  private closeOutputTerminalAfterPrepareFailure(): Promise<void> {
    if (this.stopAskedAt !== undefined) {
      void this.outputTerminal.close()
      return Promise.resolve()
    }
    return this.outputTerminal.close({
      clock: this.dependencies.clock,
      timeoutMs: NODE_SERVER_STOP_DEADLINE_MS,
    })
  }

  /** Throws the stop's own wording when the run was stopped while the learner was asked. */
  private assertStillLive(): void {
    if (this.core.lifecycle !== 'live') throw this.preparationEndedError()
  }

  /**
   * Says why the preparation ended early: a time limit in its own words, anything else as the stop.
   * @returns The error the preparation rejects with.
   */
  private preparationEndedError(): StudyError {
    if (this.cause?.kind === 'limit')
      return new StudyError(
        'RUNTIME_FAILED',
        `The run's time limit (${this.cause.limit}) was reached while it was preparing.`,
      )
    return new StudyError(
      'RUNTIME_FAILED',
      'The run was stopped while it was preparing.',
    )
  }

  /** Marks a failure after the spawn: its side effects are unknown. */
  private afterSpawn(error: unknown): unknown {
    return error instanceof StudyError
      ? this.withUnknownSideEffects(error)
      : error
  }

  /** Revalidates package root, entry, disk source hashes, realpath identity, package containment, and open editor documents before Bun hold or gate release. */
  private async revalidatePreparedSources(signal: AbortSignal): Promise<void> {
    const launch = this.preparedLaunch
    const initialStops = this.preparedStops
    if (!launch || !initialStops) return
    signal.throwIfAborted()
    const latestLaunch = await this.recheckLaunchIdentity(launch)
    signal.throwIfAborted()
    await this.verifyCitedEntryDiskHash(latestLaunch.entry, signal)
    signal.throwIfAborted()
    const latestStops = await this.resolveStops()
    signal.throwIfAborted()
    assertNodeScriptStopsInPackage(
      this.input.workspace,
      latestLaunch,
      latestStops,
    )
    const filesUnchanged =
      latestStops.length === initialStops.length &&
      latestStops.every(
        (stop, index) => stop.file === initialStops[index]?.file,
      )
    if (!filesUnchanged)
      throw new StudyError(
        'SOURCE_CHANGED',
        'A cited stop path changed on disk while preparing the script. Read the source again, publish the article again and start a new run.',
      )
    this.core.requireDebugger().assertSourcesUnchanged()
  }

  /** Re-resolves `packageRoot` and `entry` containment without re-probing the external Bun binary and refuses if either canonical path changed. */
  private async recheckLaunchIdentity(
    launch: ResolvedNodeServerLaunch,
  ): Promise<ResolvedNodeServerLaunch> {
    const bunLoader = launch.loader.kind === 'bun' ? launch.loader : undefined
    const reuseBun = bunLoader
      ? async () => ({
          executable: bunLoader.executable,
          version: bunLoader.version,
        })
      : undefined
    let latestLaunch: ResolvedNodeServerLaunch
    try {
      latestLaunch = await this.dependencies.resolveLaunch(
        this.input.workspace,
        this.input.configuration,
        reuseBun,
        BUN_SCRIPT_BOOTSTRAP,
      )
    } catch (error) {
      throw describeNodeScriptRefusal(error)
    }
    if (
      latestLaunch.packageRoot !== launch.packageRoot ||
      latestLaunch.entry !== launch.entry
    )
      throw new StudyError(
        'SOURCE_CHANGED',
        'The script entry or package folder changed on disk while preparing the run. Read the source again, publish the article again and start a new run.',
      )
    return latestLaunch
  }

  /** Reads the entry file bytes with abort support, failing with `SOURCE_CHANGED` if a previously-hashed entry disappeared while propagating aborts verbatim. */
  private async readEntryBytesForHash(
    entryFile: string,
    entryRelative: string,
    signal: AbortSignal,
  ): Promise<Buffer | undefined> {
    try {
      return await readFile(entryFile, { signal })
    } catch (error) {
      if (signal.aborted) throw error
      if (this.initialEntryDiskHash !== undefined)
        throw new StudyError(
          'SOURCE_CHANGED',
          `The script entry ${entryRelative} could not be read on disk while preparing the run. Read the source again, publish the article again and start a new run.`,
        )
      // Unit tests with virtual paths that never existed on disk leave entry checks to resolveStops/open buffers.
      return undefined
    }
  }

  /** Re-hashes the closed entry file on disk against its cited hash (when cited in the book) and its initial launch-resolution hash so entry edits or post-confirmation swaps never execute undetected. */
  private async verifyCitedEntryDiskHash(
    entryFile: string,
    signal: AbortSignal,
  ): Promise<void> {
    const entryRelative = repositoryPosixPath(this.input.workspace, entryFile)
    const citedEntry = this.input.citedSources.find(
      (source) => source.path === entryRelative,
    )
    if (!citedEntry && this.initialEntryDiskHash === undefined) return
    const bytes = await this.readEntryBytesForHash(
      entryFile,
      entryRelative,
      signal,
    )
    if (!bytes) return
    const currentHash = sha256(bytes)
    if (citedEntry && currentHash !== citedEntry.hash)
      throw new StudyError(
        'SOURCE_CHANGED',
        `The cited script entry ${citedEntry.path} changed on disk while preparing the run. Read the source again, publish the article again and start a new run.`,
      )
    if (
      this.initialEntryDiskHash !== undefined &&
      currentHash !== this.initialEntryDiskHash
    )
      throw new StudyError(
        'SOURCE_CHANGED',
        `The script entry ${entryRelative} changed on disk while preparing the run. Read the source again, publish the article again and start a new run.`,
      )
  }

  /** Resolves the declared stops, refusing in the script's own words. */
  private async resolveStops() {
    const { workspace, configuration } = this.input
    try {
      return await this.dependencies.resolveStops(workspace, configuration)
    } catch (error) {
      throw describeNodeScriptRefusal(error)
    }
  }

  /** Resolves the real package root, entry and loader, refusing in the script's own words. */
  private async resolveLaunch() {
    const { workspace, configuration } = this.input
    try {
      const launch = await this.dependencies.resolveLaunch(
        workspace,
        configuration,
      )
      const scriptArgs = configuration.args
      return {
        ...launch,
        // The library's resolve hook loads after the tsx loader (or alone with loader: "node").
        ...(this.libraryPackage
          ? { libraryArguments: this.libraryPackage.nodeArguments }
          : {}),
        // Bounded script CLI arguments are appended verbatim after the verified `<entry>` with `shell: false`.
        ...(scriptArgs && scriptArgs.length > 0 ? { scriptArgs } : {}),
      }
    } catch (error) {
      throw describeNodeScriptRefusal(error)
    }
  }

  /**
   * Checks everything that runs nothing of the repository before the learner is asked, so a run that cannot start is never offered (for `loader: "bun"` the installed Bun is asked for its version, in an empty folder of its own): the package root, entry, loader and stops resolve, every stop lies in the package's own source, and any declared CLI arguments fit the full redacted modal preview limit.
   * @throws `NODE_SCRIPT_SOURCE_REFUSED` (with `sideEffects: none`) or `SOURCE_CHANGED`.
   */
  private async checkSource(): Promise<void> {
    const [stops, launch] = [
      await this.resolveStops(),
      await this.resolveLaunch(),
    ]
    assertNodeScriptStopsInPackage(this.input.workspace, launch, stops)
    this.argsPreview = formatCliArgsForModal(
      this.input.configuration.args ?? [],
      this.privateRootHider,
      {
        maxChars: NODE_SCRIPT_MODAL_ARGS_PREVIEW_MAX_CHARS,
        errorCode: 'NODE_SCRIPT_SOURCE_REFUSED',
        nothingDoneMessage: 'Nothing was run.',
      },
    )
    this.examplePackageRoot = launch.packageRoot
  }

  /**
   * A run without `library`: lists the installed copies of the opened repository's own packages the Example depends on, so the run resource can say their correspondence to the checked-out source is unverified.
   * Best effort: a failure lists nothing, and no `origin` remote lists nothing.
   */
  private async discloseInstalledCopies(): Promise<void> {
    const list = this.dependencies.listPackageCopies
    if (this.input.configuration.library || !list || !this.examplePackageRoot)
      return
    const copies = await list(
      this.examplePackageRoot,
      this.disclosureAbort.signal,
    ).catch((): RepositoryPackageCopy[] => [])
    if (copies.length > 0) this.packageCopies = copies
  }

  /**
   * Builds and packs the declared library after the learner confirmed, in the `building` phase, then reports `library.prepared` to the history. A run without `library` does nothing here.
   * A stop that arrives while it builds is waited for within the stop bound ({@link OwnedNodeScriptRun.stop}); a build that settles after the run abandoned it removes its own folder.
   * @throws `LIBRARY_BUILD_UNSUPPORTED` or `LIBRARY_BUILD_FAILED` as the build raised them; `RUNTIME_FAILED` when the stop ended the build with the sources verified unchanged.
   */
  private async buildLibrary(): Promise<void> {
    const { configuration } = this.input
    if (!configuration.library) return
    const { prepareLibrary } = this.dependencies
    if (!prepareLibrary || !this.examplePackageRoot)
      throw new StudyError(
        'PREREQUISITE_MISSING',
        'The library route is unavailable in this editor.',
        undefined,
        undefined,
        undefined,
        { sideEffects: 'none' },
      )
    this.assertStillLive()
    this.building = true
    this.notify()
    const build = prepareLibrary({
      configuration,
      examplePackageRoot: this.examplePackageRoot,
      signal: this.buildAbort.signal,
    })
    // The first observer of the build: the package is held before anyone else sees the build settle.
    this.buildSettled = build.then(
      (built) => {
        this.libraryPackage = built
        // A build the run no longer waits for removes its own folder.
        if (this.wasBuildAbandoned) void this.releaseLibrary()
      },
      () => undefined,
    )
    const abandoned = new Promise<never>((_resolve, reject) => {
      this.abandonBuild = reject
    })
    // The race below observes it; this keeps an unobserved rejection from surfacing.
    abandoned.catch(() => undefined)
    try {
      await Promise.race([build, abandoned])
    } catch (error) {
      throw this.describeLibraryFailure(error)
    } finally {
      this.building = false
      this.notify()
    }
    this.assertStillLive()
    const facts = this.libraryPackage?.facts
    if (!facts) return
    // Reported once, before the script's own entries.
    this.activeHistory?.libraryPrepared(this.core.elapsedSinceLaunchMs(), {
      package: facts.package,
      version: facts.version,
      packageRoot: facts.packageRoot,
      revision: facts.revision,
      dirty: facts.dirty,
      packageManager: facts.packageManager.name,
      buildMs: facts.buildMs,
      packMs: facts.packMs,
      tarballSha256: facts.tarballSha256,
      installedVersion: facts.installedVersion,
    })
    this.preparedReported = true
    this.notify()
  }

  /**
   * Turns what the build raised into the run's failure and keeps the folder's removal state: a stop's cancellation reads as the stop, and a build error keeps its own code, reason and details.
   * @param error - What the build raised.
   * @returns The error the preparation rejects with.
   */
  private describeLibraryFailure(error: unknown): unknown {
    if (error instanceof LibraryPackageCancelled) {
      this.libraryCleanup = error.cleanup
      return this.preparationEndedError()
    }
    const cleanup = error instanceof StudyError && error.details?.cleanup
    if (cleanup === 'removed' || cleanup === 'pending')
      this.libraryCleanup = cleanup
    return error
  }

  /**
   * Removes the library's private folder once, waiting at most what is left of the stop bound when a stop was asked (the library's default bound otherwise); a removal that outlasts the wait continues in the background and reads `pending`.
   * Called at every ending and by a failed or stopped preparation; safe to call again.
   * @returns Resolves when the removal finished or the wait passed; never rejects.
   */
  private releaseLibrary(): Promise<void> {
    const built = this.libraryPackage
    // Nothing to remove yet: a build that settles later removes its own folder.
    if (!built) return Promise.resolve()
    this.libraryRelease ??= (async () => {
      const left =
        this.stopAskedAt === undefined
          ? undefined
          : Math.max(
              0,
              NODE_SERVER_STOP_DEADLINE_MS -
                (this.dependencies.clock.now() - this.stopAskedAt),
            )
      try {
        this.libraryCleanup = (await built.dispose(left)).cleanup
      } catch {
        this.libraryCleanup = 'pending'
      }
      this.notify()
    })()
    return this.libraryRelease
  }

  /**
   * Waits for the build a stop found under way, within the stop bound: the build's own tree end and source comparison decide its error. A build still unsettled at the bound is abandoned and the preparation rejects with `tracked-files-unverified`, because the comparison did not finish; the build removes its own folder when it ends (D21, D27).
   * @returns Resolves once the build settled or the bound passed; never rejects.
   */
  private waitForBuild(): Promise<void> {
    if (!this.buildSettled || !this.building) return Promise.resolve()
    this.buildStopWait ??= (async () => {
      this.buildAbort.abort()
      this.notify()
      let cancel = (): void => undefined
      const bound = new Promise<false>((resolve) => {
        cancel = this.dependencies.clock.set(
          () => resolve(false),
          NODE_SERVER_STOP_DEADLINE_MS,
        )
      })
      const settled = await Promise.race([
        this.buildSettled?.then(() => true as const),
        bound,
      ])
      cancel()
      if (settled) return
      this.wasBuildAbandoned = true
      this.libraryCleanup = 'pending'
      this.abandonBuild?.(
        createLibraryBuildError(
          'LIBRARY_BUILD_FAILED',
          'tracked-files-unverified',
          "The library build's processes could not be confirmed ended within the stop's bound, so the repository's files could not be checked.",
          { cleanup: 'pending' },
        ),
      )
    })()
    return this.buildStopWait
  }

  /**
   * Asks the learner in the editor and waits at most the pause hold; a cancel, a dismissal or no answer ends the run before the script or a library build is started.
   * @throws `SCRIPT_NOT_CONFIRMED` with `sideEffects: none`.
   */
  private async askLearner(): Promise<void> {
    const { configuration, runId } = this.input
    const declared = configuration.library
    // The dialog names the library and its package manager when it can read them (best effort).
    if (declared && this.dependencies.describeLibrary)
      this.libraryPlan = await this.dependencies
        .describeLibrary(declared.packageRoot)
        .catch(() => undefined)
    this.confirmation = 'awaiting-learner'
    this.notify()
    const answered = new Promise<boolean>((resolve) => {
      this.dependencies
        .confirmRun(
          {
            runId,
            entry: configuration.entry,
            packageRoot: configuration.packageRoot,
            loader: configuration.loader,
            ...(configuration.nodeOptions
              ? { nodeOptions: nodeOptionWords(configuration.nodeOptions) }
              : {}),
            ...(this.argsPreview ? { argsPreview: this.argsPreview } : {}),
            ...(declared
              ? {
                  library: {
                    package: this.libraryPlan?.package ?? declared.packageRoot,
                    packageRoot: declared.packageRoot,
                    packageManager:
                      this.libraryPlan?.packageManager ?? 'the package manager',
                  },
                }
              : {}),
          },
          this.confirmAbort.signal,
        )
        .then(resolve, () => resolve(false))
    })
    let cancelWait = (): void => undefined
    const timedOut = new Promise<false>((resolve) => {
      cancelWait = this.dependencies.clock.set(
        () => resolve(false),
        REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
      )
    })
    // A stop or limit answers no at once, whether or not the asker honours the signal.
    const aborted = new Promise<false>((resolve) => {
      const { signal } = this.confirmAbort
      if (signal.aborted) resolve(false)
      else
        signal.addEventListener('abort', () => resolve(false), { once: true })
    })
    const confirmed = await Promise.race([answered, timedOut, aborted])
    cancelWait()
    // The dialog cannot be closed; its asker ignores a late answer once this signal aborted.
    this.confirmAbort.abort()
    this.confirmation = confirmed ? 'confirmed' : 'declined'
    this.notify()
    // A stop or limit that cut the wait short is reported in its own words, not as the learner's refusal.
    if (!confirmed) this.assertStillLive()
    if (!confirmed)
      throw new StudyError(
        'SCRIPT_NOT_CONFIRMED',
        'The learner did not confirm running the script, so nothing was run.',
        undefined,
        undefined,
        undefined,
        { sideEffects: 'none', confirmation: 'declined' },
      )
  }

  // ---------------------------------------------------------------- the script's run

  /** Follows the process's own exit event (falling back to `whenExited()` when an adapter omits `whenExitEvent`): the end fact, then output until both pipes close or the settle passes. */
  private watchExit(process: OwnedNodeProcess): void {
    const exitFact = process.whenExitEvent?.() ?? process.whenExited()
    void exitFact.then((fact) => {
      this.exit = fact
      // Stop running-time accounting immediately; keep `cancelRunDeadline` intact while unprepared so post-exit finalization stays bounded until stopped.
      this.gateClockHeld = false
      this.runningTime.stop()
      this.cancelExitDeadline?.()
      this.cancelSettle?.()
      if (this.released) this.cancelRunDeadline?.()
      // An exit before execution started (or while paused at the Bun entry gate) is a failure, not an end.
      if (!this.canExitNaturally)
        this.core.failRun(
          this.maskStudyError(
            serverExitedError(
              fact,
              this.maskArgText(
                hidePrivateRoots(process.output(), this.core.privateRoots()),
              ),
              this.input.workspace,
            ),
          ),
        )
      const closed = process.whenExited()
      let resolveSettle = (): void => undefined
      const settled = new Promise<void>((resolve) => {
        resolveSettle = resolve
        this.cancelSettle = this.dependencies.clock.set(
          resolve,
          NODE_SERVER_EXIT_SETTLE_MS,
        )
      })
      void Promise.race([closed, settled]).then(() => {
        resolveSettle()
        this.exitSettledForStop = true
        // Wait until `released` (`afterRelease`) so Bun post-hold source revalidation completes before `core.stop()` aborts preparation.
        if (this.released && this.canExitNaturally)
          void this.core.stop().catch(() => undefined)
      })
      this.notify()
    })
  }

  /**
   * The debug session ended while the process lives: once released it gets the stop deadline to exit before the run ends with the `exit-deadline` limit.
   * @returns `false` before the release, so the core fails the run (kill first, with the session's reason); `true` once the deadline is set.
   */
  private boundExitAfterSession(): boolean {
    if (this.canExitNaturally && this.exit !== undefined) return true
    if (!this.released) return false
    if (this.exit !== undefined || this.cancelExitDeadline) return true
    this.cancelExitDeadline = this.dependencies.clock.set(
      () => this.endWithLimit('exit-deadline'),
      NODE_SERVER_STOP_DEADLINE_MS,
    )
    return true
  }

  /** Journals and records one chunk of the script's output, mirroring it to the left editor terminal when open. */
  private onScriptOutput(event: ProcessOutputEvent): void {
    const text = this.maskArgText(event.text)
    this.outputTerminal.writeText(text)
    this.activeHistory?.output(event.elapsedMs, event.channel, text)
    this.recordFromCore('node-server.output', {
      sequence: event.sequence,
      elapsedMs: event.elapsedMs,
      channel: event.channel,
      text,
    })
  }

  /** Opens a best-effort left-column editor terminal when editor presentation is wired; never fails the run on refusal. */
  private openOutputTerminal(signal?: AbortSignal): Promise<void> {
    return this.outputTerminal.open({
      kind: 'Script',
      runId: this.id,
      editor: this.input.outputTerminalEditor,
      preparePlace: this.input.prepareOutputTerminalPlace,
      signal: signal ?? this.core.signal,
      releaseBound: {
        clock: this.dependencies.clock,
        timeoutMs: NODE_SERVER_STOP_DEADLINE_MS,
      },
      privateRoots: this.core.privateRoots(),
      record: (type, detail) => this.recordFromCore(type, detail),
    })
  }

  async continue(identity: PauseIdentity): Promise<void> {
    // The run's own continuation: the declared stop the script reaches next is Codebook's.
    this.setRequestWindow(true)
    try {
      await this.core.continue(identity)
    } catch (error) {
      // A continuation that failed leaves the thread where it was, so a later resume is the learner's.
      this.setRequestWindow(false)
      throw error instanceof StudyError && this.core.launched
        ? this.maskStudyError(error)
        : error
    }
  }

  /**
   * Opens or closes the debugger's ownership window, which decides whether the stop ledger records the script's next stop as Codebook's or the learner's.
   * Called at a captured stop (closed) and by {@link OwnedNodeScriptRun.continue} (opened); a run with no bound debugger changes nothing.
   * @param open - Whether the next stop is Codebook's.
   * @example this.setRequestWindow(true) // before the run's own continue
   */
  private setRequestWindow(open: boolean): void {
    this.core.debuggerSession?.setRequestWindow(open)
  }

  // ---------------------------------------------------------------- the end

  /** Ends the run with a limit Codebook enforces; the first cause stands. */
  private endWithLimit(
    limit: 'running-time' | 'run-deadline' | 'exit-deadline',
  ): void {
    if (this.cause || this.exit !== undefined) return
    this.cause = { kind: 'limit', limit }
    // A limit reached while the learner is asked ends the wait too.
    this.confirmAbort.abort()
    this.disclosureAbort.abort()
    // A limit reached while the library builds ends the build like a stop does.
    void (this.building ? this.stop() : this.core.stop()).catch(() => undefined)
  }

  /** Stops every timer of the run's own. */
  private cancelTimers(): void {
    this.gateClockHeld = false
    this.runningTime.stop()
    this.cancelRunDeadline?.()
    this.cancelSettle?.()
    this.cancelExitDeadline?.()
  }

  /**
   * Reports the end once the process group is released: the cause Codebook started, else the pause hold, else the process's own exit. A run that failed unexpectedly, or never launched, reports none.
   * Called whenever the core changes.
   */
  private finalizeIfStopped(): void {
    if (this.core.lifecycle !== 'stopped') return
    this.cancelTimers()
    // The run is over: the debugger's ownership window closes so a later pause of the learner stays theirs.
    if (!this.didCloseWindow) {
      this.didCloseWindow = true
      this.setRequestWindow(false)
    }
    this.releaseLibraryOnStop()
    const launched = this.core.launched
    if (this.end || this.libraryEnding || !launched || this.visibleFailure())
      return
    const view = this.buildEndView(launched)
    if (this.libraryPackage) {
      this.endLibraryRun(view)
      return
    }
    this.end = view
    const { output: _output, ...historyEnd } = view
    this.activeHistory?.end(this.core.elapsedSinceLaunchMs(), historyEnd)
  }

  /** Releases an unlaunched library or finishes library observation when a launched library run ended with a visible failure. */
  private releaseLibraryOnStop(): void {
    if (!this.libraryPackage) return
    // A library whose script never started is released here.
    if (!this.core.launched) void this.releaseLibrary()
    // A launched run that failed visibly still reads the observation and appends it before the release (D24).
    else if (this.visibleFailure()) this.endLibraryRun(undefined)
  }

  /** Builds the completed run's end view after masking sensitive CLI arguments ahead of tail truncation. */
  private buildEndView(launched: OwnedNodeProcess): NodeScriptEndView {
    const cause =
      this.cause ??
      (this.core.runFailure?.code === CORE_PAUSE_HOLD_CODE
        ? ({ kind: 'limit', limit: 'pause-hold' } as const)
        : undefined)
    const accounting = this.core.captureAccounting()
    const roots = this.core.privateRoots()
    // Mask both raw and root-hidden CLI argument forms BEFORE `describeNodeScriptEnd` truncates to 4,096 bytes so truncation never splits an unmasked sentinel.
    const maskedOutput = this.maskArgText(
      hidePrivateRoots(launched.output(), roots),
    )
    return describeNodeScriptEnd({
      cause,
      exit: this.exit,
      declaredStopIndices: this.core
        .snapshot()
        .stops.map((stop) => stop.declaredStopIndex),
      stopsReached: accounting.stopsReached,
      captureBudgetExhausted: accounting.captureBudgetExhausted,
      groupNotSignalled: this.core.unsignalledGroup(),
      output: maskedOutput,
      roots,
    })
  }

  /**
   * Ends a run with `library` in one order, whatever ended it (the script's exit, a stop, a limit, a visible failure): the process tree is already confirmed ended, then the observation file is read, `library.observed` is appended, the history ends, and last the private folder is removed (D24, D27).
   * Why the order: the history takes no entry after its end, and the folder holds the observation file; the removal's state (`removed` or `pending`) reaches the run resource beside the stop's own answer.
   * Called by {@link OwnedNodeScriptRun.finalizeIfStopped} once the core's stop completed for a launched run. The steps run under a `finally`: a step that throws still sets the end and releases the folder, and never rejects the stop.
   * @param view - The run's end, already described; `undefined` for a visible failure, which reports no end of its own (the history is sealed with the failure).
   */
  private endLibraryRun(view: NodeScriptEndView | undefined): void {
    const built = this.libraryPackage
    if (!built || this.libraryEnding) return
    this.libraryEnding = (async () => {
      const elapsedMs = this.core.elapsedSinceLaunchMs()
      try {
        // A file that cannot be read (or is gone) is an unreadable observation, never a negative.
        const seen = await built
          .finishObservation()
          .catch((): LibraryObservation => ({
            loaded: false,
            loadCount: 0,
            otherCopyLoaded: false,
            observation: 'unreadable',
          }))
        this.libraryObservation = seen
        this.activeHistory?.libraryObserved(elapsedMs, {
          loaded: seen.loaded,
          loadCount: seen.loadCount,
          otherCopyLoaded: seen.otherCopyLoaded,
          ...(seen.otherCopyPath === undefined
            ? {}
            : { otherCopyPath: seen.otherCopyPath }),
          observation: seen.observation,
        })
        if (view) {
          const { output: _output, ...historyEnd } = view
          this.activeHistory?.end(elapsedMs, historyEnd)
        }
      } catch {
        // A step that threw must not keep the end or the folder: the finally below completes the ending.
      } finally {
        if (view) this.end = view
        this.libraryEnded = true
        this.notify()
        await this.releaseLibrary()
      }
    })()
  }

  /** Closes the run's output terminal within the remaining stop budget, retrying on repeat `stop()` if native `terminal.dispose()` threw earlier. */
  private async closeOutputTerminalBounded(
    attemptStartedAtMs: number,
  ): Promise<void> {
    if (this.outputTerminal.hasPendingClose())
      this.stopTerminalClose = undefined
    this.stopTerminalClose ??= this.outputTerminal.close({
      clock: this.dependencies.clock,
      timeoutMs: this.remainingStopBudgetMs(attemptStartedAtMs),
    })
    await this.stopTerminalClose
    if (this.outputTerminal.hasPendingClose())
      this.stopTerminalClose = undefined
  }

  /** Stops the process core and masks sensitive CLI arguments in any post-spawn `StudyError` raised while stopping. */
  private async stopCoreMasked(): Promise<void> {
    try {
      await this.core.stop()
    } catch (error) {
      throw error instanceof StudyError && this.core.launched
        ? this.maskStudyError(error)
        : error
    }
  }

  async stop(): Promise<void> {
    // A script that already ended, or a limit already under way, keeps its own cause.
    if (!this.cause && this.exit === undefined && !this.end)
      this.cause = { kind: 'stopped' }
    const attemptStartedAtMs = this.dependencies.clock.now()
    this.stopAskedAt ??= attemptStartedAtMs
    this.confirmAbort.abort()
    this.disclosureAbort.abort()
    // A stop that finds the library building waits for the build's own ending within the stop bound.
    await this.waitForBuild()
    await this.stopCoreMasked()
    await this.closeOutputTerminalBounded(attemptStartedAtMs)
    this.finalizeIfStopped()
    await this.libraryEnding
    // A library built for a script that never ended is removed with the stop.
    if (this.libraryPackage && !this.end) await this.releaseLibrary()
  }
}

/**
 * Creates the run of one node-script declaration, to be prepared (checks, confirmation, launch), continued and stopped by the service.
 * Called by the environment's `createNodeScriptRun` hook, which supplies the product's dependencies; tests supply fakes.
 * @param input - The repository, the strictly parsed declaration, the event journal, the cited sources, the run id and the dependencies.
 * @returns The run; nothing is spawned until `prepare()` is called and the learner confirms.
 * @example
 * const run = createOwnedNodeScriptRun({ workspace, configuration, record, citedSources, runId, dependencies })
 * await run.prepare() // resolves when run.view().state is 'running'
 */
export function createOwnedNodeScriptRun(
  input: NodeScriptRunInput,
): NodeScriptRuntime {
  return new OwnedNodeScriptRun(input)
}
