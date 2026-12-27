import {
  BUN_SCOPES_NOT_SAVED_LIMITATION,
  NODE_SERVER_HISTORY_FRAME_NAME_LIMIT_CHARS,
  NODE_SERVER_HISTORY_UNAVAILABLE_PATH_LIMIT_CHARS,
  NODE_SERVER_OUTPUT_COALESCE_MS,
  NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS,
  PHP_DATA_SET_MAX_CHARS,
  REPLAY_SCOPE_NOT_CAPTURED_TEXT,
  VALUE_NOT_SET_REASON,
} from './constants'
import type { OutputChannel } from './domainTypes'
import type { NodeRunWriterStop } from './nodeRunHistoryEvidence'
import type {
  NodeServerDebuggerPause,
  NodeServerStopCapture as NodeServerDebuggerCapture,
} from './nodeServerDebugger'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { NodeServerStopCause } from './runtime'
import { cutTextToLength } from './utils/cutTextToLength'
import {
  createSnapshotTextMask,
  type TextRule,
} from './utils/formatMaskedBoundedText'
import { hideTrailingRootPrefix } from './utils/hideTrailingRootPrefix'
import { maskSavedDebugSnapshot } from './utils/maskSavedDebugSnapshot'
import { maskSavedFacts } from './utils/maskSavedFacts'
import { redactSecretText } from './utils/redactSecretText'
import { resolveServerStopFrame } from './utils/resolveServerStopFrame'
import type { CauseRoots } from './utils/sanitizeCause'

/** What a history sink needs of a node run's writer, whatever its profile: output, stops, the capture budget and the failure mark. */
export interface NodeRunHistoryWriterPort {
  /** Whether output is dropped for good (cut, failed or closed). */
  readonly outputCut: boolean
  appendOutput(event: {
    elapsedMs: number
    channel: OutputChannel
    text: string
  }): Promise<void>
  appendStop(capture: NodeRunWriterStop): Promise<void>
  markCaptureBudgetExhausted(): void
  markFailed(error: Error): void
}

/** What a node run's history sink needs from outside. */
export type NodeRunHistorySinkInput<Writer extends NodeRunHistoryWriterPort> = {
  writer: Writer
  /** Hides the private roots of a text (the service's storage, the workspace, the home directory); applied to every recorded text before it is masked. */
  sanitize: (text: string) => string
  /** Optional private-root hider without CLI-argument masking for verified non-runtime metadata (`stop.path`, `frame.source.name`, declared fact/unavailable keys, library metadata); defaults to `sanitize`. */
  hidePathRoots?: (text: string) => string
  /** The private roots behind `sanitize`, frozen for this run (the one snapshot the run's output stage and response sanitizer hide with too): a debugger text the capture cut inside a root is hidden by them, since `sanitize` cannot match a fragment. Every private root the service knows lies under the home root or is a workspace or storage root known at the start; a folder added mid-run is hidden from the next run on. */
  roots?: CauseRoots
  /** Runs `callback` once after `ms` and returns what cancels it; a test replaces the timer. */
  schedule?: (callback: () => void, ms: number) => () => void
  /** Told once, with the first fault of the sink itself (not a refused append, which the writer already holds). */
  onFault?: (error: unknown) => void
  /** Told once, when the first queued entry is refused or fails or the sink itself faults, so the status item says at once that recording stopped. */
  onAppendFailed?: () => void
}

/** One output chunk run waiting to become an entry. */
type PendingOutput = {
  channel: OutputChannel
  /** The chunks so far, private roots hidden, secrets not yet masked: masking waits for the whole run so a secret split between two chunks is still seen whole. */
  text: string
  /** The time of its first chunk, the entry's time. */
  at: number
  /** The time of its latest chunk, which the next chunk is measured from. */
  lastAt: number
}

/**
 * Hides private roots and masks secrets in every free text a captured snapshot carries beside its variables (frame and scope names, unavailable reasons, source names, recorded caller locations, limitations) before it is stored; {@link maskSavedDebugSnapshot} does it for the variables; the executed source text is the learner's own and stays as it ran.
 * @param snapshot - The run's captured snapshot.
 * @param hide - Hides private roots, then masks secrets, in one text ({@link NodeRunHistorySinkBase}'s own).
 * @returns A copy with every such text hidden and masked.
 * @example maskSnapshotFrames(snapshot, hide).frames[0]?.name // => 'handler Bearer [masked]'
 */
function maskSnapshotFrames(
  snapshot: ReplayDebugSnapshot,
  hide: (text: string) => string,
  hidePath: (text: string) => string = hide,
): ReplayDebugSnapshot {
  return {
    ...snapshot,
    frames: snapshot.frames.map((frame) => ({
      ...frame,
      name: hide(frame.name),
      // An absent optional text stays absent.
      ...(frame.source
        ? { source: { ...frame.source, name: hidePath(frame.source.name) } }
        : {}),
      ...(frame.sourceUnavailable === undefined
        ? {}
        : { sourceUnavailable: hide(frame.sourceUnavailable) }),
      // A caller frame's recorded location is the debugger's own text: its name and path lose private roots like every other captured path.
      ...(frame.recordedLocation
        ? {
            recordedLocation: {
              name: hide(frame.recordedLocation.name),
              ...(frame.recordedLocation.path === undefined
                ? {}
                : { path: hide(frame.recordedLocation.path) }),
            },
          }
        : {}),
      ...(frame.unavailable === undefined
        ? {}
        : { unavailable: hide(frame.unavailable) }),
      scopes: frame.scopes.map((scope) => ({
        ...scope,
        name: hide(scope.name),
        ...(scope.unavailable === undefined
          ? {}
          : {
              // Preserve Codebook's static policy sentinel verbatim so CLI args never break `isPresentableServerStop`.
              unavailable:
                scope.unavailable === REPLAY_SCOPE_NOT_CAPTURED_TEXT
                  ? scope.unavailable
                  : hide(scope.unavailable),
            }),
      })),
    })),
    limitations: snapshot.limitations.map((limitation) =>
      limitation === BUN_SCOPES_NOT_SAVED_LIMITATION
        ? limitation
        : hide(limitation),
    ),
  }
}

/** The default timer: a real one that never keeps the process alive. */
function realSchedule(callback: () => void, ms: number): () => void {
  const timer = setTimeout(callback, ms)
  timer.unref()
  return (): void => clearTimeout(timer)
}

/**
 * The part of a node run's history sink every profile shares: one monotonic clock, coalesced and redacted output, hash-checked and masked stop captures, the capture-budget mark, and the guard that keeps a fault of the sink away from the live run.
 * The node-server sink adds the request; the node-script sink adds the end. Every text is hidden of private roots and masked before it is queued, so nothing the live run would not show reaches a file.
 * @example class MySink extends NodeRunHistorySinkBase<MyWriter> { … }
 */
export abstract class NodeRunHistorySinkBase<
  Writer extends NodeRunHistoryWriterPort,
> {
  private readonly schedule: NonNullable<
    NodeRunHistorySinkInput<Writer>['schedule']
  >
  /** The latest time any entry carried: the clock never moves back, whatever order the run's reports arrive in. */
  private lastMs = 0
  private pendingOutput?: PendingOutput
  private cancelFlush?: () => void
  private readonly hits = new Map<number, number>()
  /** Whether a report made the sink itself fail; known in that turn, before the writer's queue comes to it. */
  protected faulted = false
  /** Whether {@link NodeRunHistorySinkInput.onAppendFailed} was told. */
  private appendFailureReported = false

  constructor(protected readonly input: NodeRunHistorySinkInput<Writer>) {
    this.schedule = input.schedule ?? realSchedule
  }

  /**
   * Takes the chunk a run printed, already through its output redactor; chunks of one channel within the coalescing window join one entry.
   * @param elapsedMs - Milliseconds since the launch.
   * @param channel - The stream the chunk came from.
   * @param text - The chunk.
   * @example sink.output(120, 'stdout', 'listening\n')
   */
  output(elapsedMs: number, channel: OutputChannel, text: string): void {
    this.guard(() => {
      // Once the writer drops output for good (cut, failed or closed), no later chunk is sanitized, queued or scheduled.
      if (this.input.writer.outputCut) {
        this.pendingOutput = undefined
        this.cancelFlush?.()
        this.cancelFlush = undefined
        return
      }
      const at = this.tick(elapsedMs)
      const raw = this.input.sanitize(text)
      if (!raw) return
      const pending = this.pendingOutput
      // Chunks of one channel within the coalescing window join one entry, up to the entry's own bound.
      if (
        pending &&
        pending.channel === channel &&
        at - pending.lastAt <= NODE_SERVER_OUTPUT_COALESCE_MS &&
        pending.text.length + raw.length <= NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS
      ) {
        pending.text += raw
        pending.lastAt = at
        return
      }
      this.flushOutput()
      this.pendingOutput = { channel, text: raw, at, lastAt: at }
      this.cancelFlush = this.schedule(
        () => this.guard(() => this.flushOutput()),
        NODE_SERVER_OUTPUT_COALESCE_MS,
      )
    })
  }

  /** The run refused a hit beyond its capture budget. */
  markCaptureBudgetExhausted(): void {
    this.guard(() => this.input.writer.markCaptureBudgetExhausted())
  }

  /**
   * Queues the output still waiting to be coalesced, so the seal's `end` follows it; called by the seal coordinator before it seals and before every structural entry.
   * @example sink.flush()
   */
  flush(): void {
    this.guard(() => this.flushOutput())
  }

  /**
   * Records one captured hit of a declared stop: counts the declared stop's hits, hides and masks every text, and queues the stop with its source.
   * @param at - The entry's time, from {@link structural}.
   * @param pause - The pause the capture belongs to.
   * @param generation - The debug generation of the hit.
   * @param read - The run's capture; `factsNotSet` names the unavailable inspections that were only not set, and `dataSet` the data set of the test the stop was reached in.
   * @param cause - Which declared request the hit belongs to; only for a history that names requests.
   * @returns Settles when the stop is durable.
   * @example this.guard(() => this.captureStop(this.structural(elapsedMs), pause, generation, read))
   */
  protected captureStop(
    at: number,
    pause: Pick<NodeServerDebuggerPause, 'declaredStopIndex'>,
    generation: number,
    read: NodeServerDebuggerCapture & {
      factsNotSet?: readonly string[]
      dataSet?: string | undefined
    },
    cause?: NodeServerStopCause,
  ): Promise<void> {
    const index = pause.declaredStopIndex ?? 0
    const hit = (this.hits.get(index) ?? 0) + 1
    this.hits.set(index, hit)
    const { column, frameName } = resolveServerStopFrame(read)
    // The shape rules run here too, so a fact that did not come through the capture's masks is stored masked; declared fact keys use `hidePath` so short CLI args never corrupt them.
    const facts = maskSavedFacts(
      Object.fromEntries(
        read.facts.map((fact) => [
          this.hidePath(`${fact.mode}:${fact.path}`),
          this.hideValue(fact.display),
        ]),
      ),
    )
    return this.input.writer.appendStop({
      elapsedMs: at,
      declaredStopIndex: index,
      hit,
      generation,
      ...(cause ? { cause } : {}),
      source: {
        path: read.path,
        hash: read.sourceHash,
        line: read.line,
        column,
      },
      frameName: cutTextToLength(
        this.hide(frameName),
        NODE_SERVER_HISTORY_FRAME_NAME_LIMIT_CHARS,
      ),
      ...this.recordedDataSet(read.dataSet),
      facts,
      unavailable: read.unavailable.map((path) => ({
        path: cutTextToLength(
          this.hidePath(path),
          NODE_SERVER_HISTORY_UNAVAILABLE_PATH_LIMIT_CHARS,
        ),
        reason: read.factsNotSet?.includes(path)
          ? VALUE_NOT_SET_REASON
          : 'The debugger could not read this required value at the stop.',
      })),
      // The variables are judged by their raw names before the rule hides roots and CLI arguments in them, so a short argument cannot break the detection of a secret name.
      snapshot: maskSnapshotFrames(
        maskSavedDebugSnapshot(
          read.snapshot,
          this.snapshotRuleOf((text) => this.hide(text)),
        ),
        createSnapshotTextMask(this.snapshotRuleOf((text) => this.hide(text))),
        createSnapshotTextMask(
          this.snapshotRuleOf((text) => this.hidePath(text)),
        ),
      ),
    })
  }

  /** Keeps the name of a data set, which the learner's test chose: hidden whole first, and only then cut, so a cut leaves no half of a secret. */
  private recordedDataSet(dataSet: string | undefined): { dataSet?: string } {
    const kept = cutTextToLength(
      this.hide(dataSet ?? ''),
      PHP_DATA_SET_MAX_CHARS,
    )
    return kept ? { dataSet: kept } : {}
  }

  /** Gives the rule for a snapshot's texts: a text the capture cut inside a private root loses that fragment first, since `mask` only matches whole roots. */
  private snapshotRuleOf(mask: TextRule): TextRule {
    const { roots } = this.input
    return roots ? (text) => mask(hideTrailingRootPrefix(text, roots)) : mask
  }

  /** Hides private roots, then masks secrets, in one text. */
  protected hide(text: string): string {
    return redactSecretText(this.input.sanitize(text))
  }

  /** Hides the same in what a value was shown as; a language whose live view has a rule of its own for some values follows it here. */
  protected hideValue(text: string): string {
    return this.hide(text)
  }

  /** Hides private roots (without CLI-argument masking), then masks secrets, in one verified source path or non-runtime metadata string. */
  protected hidePath(text: string): string {
    return redactSecretText(
      (this.input.hidePathRoots ?? this.input.sanitize)(text),
    )
  }

  /** Advances the one clock and returns the time an entry carries. */
  protected tick(elapsedMs: number): number {
    this.lastMs = Math.max(
      this.lastMs,
      Number.isFinite(elapsedMs) ? elapsedMs : 0,
    )
    return this.lastMs
  }

  /** The time of a structural entry, after the output that came before it was queued: structural entries are never coalesced and keep the journal's order. */
  protected structural(elapsedMs: number): number {
    this.flushOutput()
    return this.tick(elapsedMs)
  }

  /** Masks the waiting output as one text and queues it in entries of at most the entry's bound. */
  private flushOutput(): void {
    const pending = this.pendingOutput
    this.pendingOutput = undefined
    this.cancelFlush?.()
    this.cancelFlush = undefined
    if (!pending) return
    // Re-apply sanitize across the whole coalesced chunk run so a root or sensitive CLI argument split across chunks is caught whole before persisting.
    const text = redactSecretText(this.input.sanitize(pending.text))
    for (
      let start = 0;
      start < text.length;
      start += NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS
    )
      this.watch(
        this.input.writer.appendOutput({
          elapsedMs: pending.at,
          channel: pending.channel,
          text: text.slice(start, start + NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS),
        }),
      )
  }

  /** Runs one report: a throw or a rejection marks the writer failed and goes no further. */
  protected guard(action: () => Promise<void> | void): void {
    try {
      this.watch(action())
    } catch (error) {
      this.fault(error)
    }
  }

  /** Keeps a queued entry's refusal from reaching anyone: the writer already holds its first failure. */
  protected watch(queued: Promise<void> | void): void {
    if (queued)
      queued.catch(() => {
        this.reportAppendFailed()
      })
  }

  /** Tells {@link NodeRunHistorySinkInput.onAppendFailed} once, whether the first failure was a refused queued append or a synchronous fault of the sink. */
  private reportAppendFailed(): void {
    if (this.appendFailureReported) return
    this.appendFailureReported = true
    try {
      this.input.onAppendFailed?.()
    } catch {
      // The listener failing is its own matter.
    }
  }

  /** Marks the writer failed with the sink's own fault, once. */
  private fault(error: unknown): void {
    this.input.writer.markFailed(
      error instanceof Error ? error : new Error(String(error)),
    )
    // A synchronous refusal never reaches a queued append, so the status item is told here too.
    this.reportAppendFailed()
    if (this.faulted) return
    this.faulted = true
    try {
      this.input.onFault?.(error)
    } catch {
      // The listener failing is its own matter.
    }
  }
}
