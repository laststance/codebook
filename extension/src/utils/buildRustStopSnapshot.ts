import { basename, isAbsolute, relative, sep } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  REPLAY_DEBUG_MAX_DEPTH,
  REPLAY_DEBUG_MAX_VARIABLES,
  REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  RUST_REPLAY_DEBUG_MAX_VARIABLES,
} from '../constants'
import {
  replayDebugSnapshotSchema,
  type ReplayDebugSnapshot,
} from '../replayDebugSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

import type { CutCollection } from './cutSwiftCollection'
import { cutTextToLength } from './cutTextToLength'
import { findRustSecretSiblingIndexes } from './findRustSecretSiblingIndexes'
import { formatRustTextForChat } from './formatRustTextForChat'
import { rustDisplayOf } from './inspectRustVariables'
import { isInsideFolder } from './isInsideFolder'
import { plainLldbName, recordedLocalNames } from './plainLldbName'
import type { CheckedRustStop } from './planRustTestExecution'
import { recordedPath } from './recordedPath'
import { redactSecretText } from './redactSecretText'

/**
 * Why the Locals scope of a stopped frame holds no value: its list (or the frame's `scopes`) was not answered in time, or was answered with an error; the debugger reported no Locals scope; the list answered but a read of a declared value did not answer in time, so the stop's reads recorded no value at all; or another stack frame was selected before Codebook's top-level scope read reached `lldb-dap`, so none of the other frame's locals were recorded.
 * Set by {@link VscodeRustLldbDebugger} in {@link RustStopReads.locals}; each word has one fixed sentence here.
 */
export type RustLocalsNotListed =
  'timeout' | 'refused' | 'no-locals-scope' | 'value-timeout' | 'frame-changed'

/**
 * What a declared stop of a rust-test run already read, kept for its replay snapshot: the attribution's one `stackTrace` and the facts read's `scopes` and `variables` answers. Nothing in it was requested for the replay alone.
 * Filled by {@link VscodeRustLldbDebugger} while a history records the run; read by {@link buildRustStopSnapshot}.
 * @example
 * const reads: RustStopReads = { frames: [top], moreFrames: false, locals: { listed: [typo] }, opened: new Map() }
 */
export type RustStopReads = {
  /** The attribution's stack, top frame first; at most {@link RUST_REPLAY_DEBUG_MAX_FRAMES}. */
  frames: readonly DebugProtocol.StackFrame[]
  /** Whether the debugger reported more frames below these. */
  moreFrames: boolean
  /** The Locals scope of the stopped frame as listed, or why it was not listed (a fixed reason word, never the debugger's text). */
  locals:
    | { listed: readonly DebugProtocol.Variable[] }
    | { notListed: RustLocalsNotListed }
  /** The children the declared paths opened, by `variablesReference`, each list whole; a scope's own list is not among them. */
  opened: ReadonlyMap<number, readonly DebugProtocol.Variable[]>
  /** The long collections of which only the first elements are recorded, each with its masks decided before it was cut ({@link openReplayChildren}); none for a Rust stop. */
  cut?: ReadonlyMap<number, CutCollection>
}

/** What {@link buildRustStopSnapshot} builds a stop's snapshot from. */
export type RustStopSnapshotInput = {
  reads: RustStopReads
  /** The declared stop: its path as the article cites it and the SHA-256 Codebook checked before and after the build. */
  stop: Pick<CheckedRustStop, 'citedPath' | 'hash'>
  /** The run's cited sources; the stop's own text is taken from them, never from the checkout. */
  citedSources: ReadonlyArray<{ path: string; text: string }>
  /** The opened workspace folder: a caller frame's file inside it keeps its relative path. */
  workspaceRoot: string
  /** Hides the window's private folders in every text, as the facts' displays are hidden. */
  hideRoots: (text: string) => string
  /** Optional path-only private-root hider (without CLI-argument masking) for the verified top-frame `.rs` source path; defaults to `hideRoots`. */
  hidePathRoots?: (text: string) => string
  /** The required inspections the facts read could not read, as `<mode>:<path>`. */
  unavailableFacts: readonly string[]
}

/** One recorded variable of a snapshot. */
type RecordedVariable = ReplayDebugSnapshot['variables'][number]
/** One recorded frame of a snapshot. */
type RecordedFrame = ReplayDebugSnapshot['frames'][number]

/** The name the snapshot gives the stopped frame's one scope. */
const LOCALS_SCOPE_NAME = 'Locals'

/** What the Locals scope says when it holds no value, one fixed sentence per reason. */
const LOCALS_NOT_LISTED: Readonly<
  Record<RustLocalsNotListed | 'too-many', string>
> = {
  timeout: 'The locals of this function were not listed in time.',
  refused: 'The debugger did not list the locals of this function.',
  'no-locals-scope': 'The debugger listed no locals scope for this function.',
  'value-timeout':
    'A declared value of this function was not read in time, so none of its locals were recorded.',
  'frame-changed':
    'Another stack frame was selected while reading the locals of this function, so none were recorded.',
  'too-many': `This function had more than ${RUST_REPLAY_DEBUG_MAX_VARIABLES.toLocaleString('en-US')} locals, so none were recorded.`,
}

/** The snapshot's limitation when it holds caller frames: the run read the stopped function's values only, and the replay shows the sentence wherever the learner selects a frame. */
const CALLER_VALUES_NOT_RECORDED =
  'Values were recorded for the stopped function only.'

/** The snapshot's limitation when the debugger reported frames below the recorded ones. */
const STACK_BELOW_NOT_RECORDED =
  'The stack below these frames was not recorded.'

/** What an expandable value says when no declared path opened it during the run. */
const NOT_OPENED = 'Not opened during the run.'

/** What a value a sibling names secret says in place of its fields, which the run never opens. */
const MASKED_FIELDS_NOT_RECORDED =
  'The fields of a masked value are not recorded.'

/** What a value says whose fields lie below the snapshot's depth bound. */
const FIELDS_TOO_DEEP = 'Fields below this level were not recorded.'

/** What a value says whose fields would pass the snapshot's variable bound. */
const FIELDS_TOO_MANY =
  'This value had more fields than Codebook records, so none were recorded.'

/** Says how much of a long collection was recorded. */
function cutNoteOf({ rows, total }: CutCollection): string {
  const all = total.toLocaleString('en-US')
  return rows.length === 0
    ? `None of the ${all} elements were recorded: Codebook could not check them all for names of secrets.`
    : `The first ${rows.length.toLocaleString('en-US')} of ${all} elements were recorded.`
}

/** What a value reads when its display is longer than a snapshot text may be: none of it, since a part could hold half a secret. */
const VALUE_NOT_SHOWN = `[value not shown: longer than ${REPLAY_DEBUG_TEXT_LIMIT_CHARS.toLocaleString('en-US')} characters]`

/**
 * Gives a frame name or file name as the snapshot keeps it: private folders hidden and secrets masked on the whole text, then cut to the snapshot's text bound.
 * Called by {@link buildRustStopSnapshot} for every frame name and caller location.
 * @param text - The debugger's text.
 * @param hideRoots - Hides the window's private folders.
 * @returns The kept text.
 * @example shownText('closest_match', (text) => text) // => 'closest_match'
 */
function shownText(text: string, hideRoots: (text: string) => string): string {
  return cutTextToLength(
    redactSecretText(hideRoots(text)),
    REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  )
}

/**
 * Takes the stop's cited text when it is the text that ran: its SHA-256 must be the stop's, which Codebook checked against the file before and after the build.
 * Called by {@link buildRustStopSnapshot}.
 * @param input - The stop and the run's cited sources.
 * @returns The text, or `undefined` when no cited source has the stop's cited path or its text hashes otherwise.
 * @example verifiedSourceText({ stop: { citedPath: 'src/lib.rs', hash: sha256(text) }, citedSources: [{ path: 'src/lib.rs', text }] }) // => text
 */
function verifiedSourceText(
  input: Pick<RustStopSnapshotInput, 'stop' | 'citedSources'>,
): string | undefined {
  const cited = input.citedSources.find(
    (source) => source.path === input.stop.citedPath,
  )
  return cited !== undefined && sha256(cited.text) === input.stop.hash
    ? cited.text
    : undefined
}

/**
 * Gives where a caller frame ran as the replay's Call Stack names it: the file name alone, and its workspace-relative path when the file lies inside the opened workspace; no folder outside the workspace is kept.
 * Called by {@link callerFrameOf}.
 * @param source - The debugger's source of the frame, absent when it gave none.
 * @param workspaceRoot - The opened workspace folder.
 * @param hideRoots - Hides the window's private folders.
 * @returns `{ recordedLocation }`, or an empty object for a frame with no named source.
 * @example
 * callerLocationOf({ path: '/repo/src/lib.rs' }, '/repo', (text) => text) // => { recordedLocation: { name: 'lib.rs', path: 'src/lib.rs' } }
 * callerLocationOf({ path: '/rustc/abc/library/core/src/ops.rs' }, '/repo', (text) => text) // => { recordedLocation: { name: 'ops.rs' } }
 */
function callerLocationOf(
  source: DebugProtocol.Source | undefined,
  workspaceRoot: string,
  hideRoots: (text: string) => string,
): Pick<RecordedFrame, 'recordedLocation'> {
  const reported = source?.path ?? source?.name
  if (!reported) return {}
  const path = source?.path
  // Only an absolute path below the workspace keeps more than its file name.
  const inside =
    path !== undefined &&
    isAbsolute(path) &&
    isInsideFolder(workspaceRoot, path)
  return {
    recordedLocation: {
      name: shownText(basename(reported), hideRoots),
      ...(inside
        ? {
            path: shownText(
              relative(workspaceRoot, path).split(sep).join('/'),
              hideRoots,
            ),
          }
        : {}),
    },
  }
}

/**
 * Builds a caller frame of the snapshot: its name and place and where it ran, with no values (the snapshot's limitations say so).
 * Called by {@link buildRustStopSnapshot} and {@link buildBashStopSnapshot} for each frame below the stopped one.
 * @param frame - The debugger's frame.
 * @param input - The snapshot's input.
 * @returns The recorded frame.
 * @example callerFrameOf({ id: 2, name: 'run_test', line: 40, column: 5 }, input).scopes // => []
 */
export function callerFrameOf(
  frame: DebugProtocol.StackFrame,
  input: Pick<RustStopSnapshotInput, 'workspaceRoot' | 'hideRoots'>,
): RecordedFrame {
  return {
    name: shownText(frame.name, input.hideRoots),
    // A frame without line information (a system frame) still needs a place the schema accepts.
    line: Math.max(1, frame.line),
    column: Math.max(1, frame.column),
    ...callerLocationOf(frame.source, input.workspaceRoot, input.hideRoots),
    scopes: [],
  }
}

/** A recorded variable whose children the declared paths may have opened, waiting for {@link RecordedVariables.expand}. */
type WaitingFields = {
  index: number
  reference: number
  path: string
  depth: number
}

/**
 * Records a stopped frame's locals and the children the declared paths opened as the snapshot's flat variable list: every local first, in the debugger's order, then their opened fields breadth first, so each child comes after its parent.
 * Each value and type is displayed by {@link rustDisplayOf}, and each list's secret siblings are found by {@link findRustSecretSiblingIndexes}, the functions the stop's facts use; a value a sibling names secret never shows its fields.
 * Created by {@link buildRustStopSnapshot} for one stop.
 * @example
 * const recorded = new RecordedVariables({ opened }, hideRoots, 'src/lib.rs')
 * const indices = recorded.record(listed, '', 1)
 * recorded.expandAll()
 */
class RecordedVariables {
  readonly list: RecordedVariable[] = []
  private readonly waiting: WaitingFields[] = []

  constructor(
    private readonly reads: Pick<RustStopReads, 'opened' | 'cut'>,
    private readonly hideRoots: (text: string) => string,
    private readonly sourcePath: string,
  ) {}

  /**
   * Appends one list of variables (a scope's locals, or one value's fields) and queues each expandable one.
   * @param variables - The debugger's list, in its order.
   * @param parentPath - The path of the value the list belongs to; empty for the scope's locals.
   * @param depth - The list's depth in the snapshot's tree: 1 for the locals.
   * @param secretIndexes - The positions a sibling names a secret; given for a list that was cut, whose own rows do not tell.
   * @returns The indices of the appended variables.
   */
  record(
    variables: readonly DebugProtocol.Variable[],
    parentPath: string,
    depth: number,
    secretIndexes: ReadonlySet<number> = findRustSecretSiblingIndexes(
      variables,
    ),
  ): number[] {
    const names = variables.map(({ name }) => name)
    const recordedNames = parentPath
      ? names
      : recordedLocalNames(names, this.sourcePath)
    return variables.map((variable, position) => {
      // A local is judged by the name the source gives it, not by where the debugger says it was declared.
      const path = parentPath
        ? `${parentPath}.${variable.name}`
        : plainLldbName(variable.name).name
      const isSiblingSecret = secretIndexes.has(position)
      const isExpandable = variable.variablesReference > 0
      const recorded = this.recordedVariableOf(
        { ...variable, name: recordedNames[position] ?? variable.name },
        path,
        isSiblingSecret,
      )
      const index = this.list.length
      // A masked value's fields are never read, so none are shown even if some answer held them.
      this.list.push(
        isExpandable && isSiblingSecret
          ? { ...recorded, unavailable: MASKED_FIELDS_NOT_RECORDED }
          : recorded,
      )
      if (isExpandable && !isSiblingSecret)
        this.waiting.push({
          index,
          reference: variable.variablesReference,
          path,
          depth,
        })
      return index
    })
  }

  /** Expands every queued value, the ones queued while expanding included. */
  expandAll(): void {
    // The queue grows while it is read: a for…of over an array reads what is appended to it.
    for (const fields of this.waiting) this.expand(fields)
  }

  /**
   * Gives one queued value its opened fields, or the sentence why it has none: not opened during the run, below the depth bound, or past the variable bound.
   * @param fields - The queued value.
   */
  private expand(fields: WaitingFields): void {
    const variable = this.list[fields.index]!
    const cut = this.reads.cut?.get(fields.reference)
    const children = cut?.rows ?? this.reads.opened.get(fields.reference)
    if (children === undefined) {
      this.list[fields.index] = { ...variable, unavailable: NOT_OPENED }
      return
    }
    // A child at the snapshot's deepest level, or a list that would pass its variable bound, is left out whole.
    const unavailable =
      fields.depth >= REPLAY_DEBUG_MAX_DEPTH
        ? FIELDS_TOO_DEEP
        : this.list.length + children.length > REPLAY_DEBUG_MAX_VARIABLES
          ? FIELDS_TOO_MANY
          : undefined
    if (unavailable !== undefined) {
      this.list[fields.index] = { ...variable, unavailable }
      return
    }
    const childIndexes = this.record(
      children,
      fields.path,
      fields.depth + 1,
      cut?.secretIndexes,
    )
    this.list[fields.index] = {
      ...variable,
      children: childIndexes,
      ...(cut ? { unavailable: cutNoteOf(cut) } : {}),
    }
  }

  /**
   * Gives one variable as the snapshot records it, without children yet: its name escaped, its value and type displayed as the facts display them; a value longer than a snapshot text reads {@link VALUE_NOT_SHOWN}, a type longer than one is left out.
   * @param variable - The debugger's variable.
   * @param path - Its path from a local of the stopped frame.
   * @param isSiblingSecret - Whether a sibling names it a secret.
   * @returns The recorded variable.
   */
  private recordedVariableOf(
    variable: DebugProtocol.Variable,
    path: string,
    isSiblingSecret: boolean,
  ): RecordedVariable {
    const value = rustDisplayOf(
      { mode: 'value', path },
      isSiblingSecret,
      variable.value,
      this.hideRoots,
    )
    const type =
      variable.type === undefined
        ? undefined
        : rustDisplayOf(
            { mode: 'type', path },
            false,
            variable.type,
            this.hideRoots,
          )
    return {
      name: cutTextToLength(
        formatRustTextForChat(redactSecretText(variable.name), this.hideRoots),
        REPLAY_DEBUG_TEXT_LIMIT_CHARS,
      ),
      value:
        value.length <= REPLAY_DEBUG_TEXT_LIMIT_CHARS ? value : VALUE_NOT_SHOWN,
      ...(type !== undefined && type.length <= REPLAY_DEBUG_TEXT_LIMIT_CHARS
        ? { type }
        : {}),
      children: [],
    }
  }
}

/**
 * Builds the stopped frame's one scope: every listed local with the fields the declared paths opened, or no value and the sentence why when the list was not answered (in time, or at all), there was none, a declared value's read ran out of time, or it held more locals than {@link RUST_REPLAY_DEBUG_MAX_VARIABLES} (nothing is cut in the middle).
 * Called by {@link buildRustStopSnapshot}.
 * @param reads - What the stop read.
 * @param recorded - The snapshot's variable list.
 * @returns The scope.
 * @example
 * localsScopeOf({ ...reads, locals: { notListed: 'timeout' } }, recorded).unavailable // => 'The locals of this function were not listed in time.'
 * localsScopeOf({ ...reads, locals: { notListed: 'value-timeout' } }, recorded).unavailable // => 'A declared value of this function was not read in time, so none of its locals were recorded.'
 */
function localsScopeOf(
  reads: Pick<RustStopReads, 'locals'>,
  recorded: RecordedVariables,
): RecordedFrame['scopes'][number] {
  if ('notListed' in reads.locals)
    return {
      name: LOCALS_SCOPE_NAME,
      variables: [],
      unavailable: LOCALS_NOT_LISTED[reads.locals.notListed],
    }
  if (reads.locals.listed.length > RUST_REPLAY_DEBUG_MAX_VARIABLES)
    return {
      name: LOCALS_SCOPE_NAME,
      variables: [],
      unavailable: LOCALS_NOT_LISTED['too-many'],
    }
  const variables = recorded.record(reads.locals.listed, '', 1)
  recorded.expandAll()
  return { name: LOCALS_SCOPE_NAME, variables }
}

/**
 * Builds the snapshot of a verified stop from its text and reads; see {@link buildRustStopSnapshot}.
 * @param input - The snapshot's input.
 * @param text - The stop's verified source text.
 * @returns The snapshot, or `undefined` when the reads hold no frame.
 */
function snapshotOf(
  input: RustStopSnapshotInput,
  text: string,
): ReplayDebugSnapshot | undefined {
  const { reads, hideRoots, stop } = input
  const [top, ...callers] = reads.frames
  if (!top) return undefined
  const recorded = new RecordedVariables(reads, hideRoots, stop.citedPath)
  const locals = localsScopeOf(reads, recorded)
  const topFrame: RecordedFrame = {
    name: shownText(top.name, hideRoots),
    line: top.line,
    // The capture's own column rule, so the stop and its snapshot name one place.
    column: top.column > 0 ? top.column : 1,
    source: {
      text,
      hash: input.stop.hash,
      line: top.line,
      name: recordedPath(
        input.stop.citedPath,
        input.hidePathRoots ?? hideRoots,
      ),
    },
    scopes: [locals],
  }
  return {
    version: 1,
    frames: [topFrame, ...callers.map((frame) => callerFrameOf(frame, input))],
    variables: recorded.list,
    limitations: [
      ...(callers.length > 0 ? [CALLER_VALUES_NOT_RECORDED] : []),
      ...(reads.moreFrames ? [STACK_BELOW_NOT_RECORDED] : []),
      ...input.unavailableFacts.map(
        (fact) => `Required fact ${fact} could not be read at this stop.`,
      ),
    ],
  }
}

/**
 * Builds the replay snapshot of a declared rust-test stop from what the stop already read, sending no debugger request: `lldb-dap` serves one request at a time, so a request added for the replay could sit in front of the learner's `continue`.
 * The top frame carries the stop's verified source text (the cited text whose SHA-256 is the stop's), its {@link recordedPath} and its Locals: every listed local in the debugger's order, each with the fields the declared paths opened (an expandable local nobody opened says so). Caller frames carry their name, place and where they ran, and no values. Every value is displayed and masked by {@link rustDisplayOf}, the function the stop's facts use, so a value reads one text in both; every `unavailable` and limitation text is a fixed sentence of this module, never the debugger's words.
 * Pure and synchronous; it never throws to its caller.
 * Called by {@link VscodeRustLldbDebugger} once a declared stop's pause is still current after its reads, only while a history records the run.
 * @param input - The stop, what it read, the run's cited sources and the hider of private folders.
 * @returns A snapshot that passes {@link replayDebugSnapshotSchema}; `undefined` when the stop's cited text is missing or does not hash to the stop's hash (or, against every expectation, the snapshot would not pass the schema), so the history stores the stop without one.
 * @example
 * buildRustStopSnapshot({ reads, stop: { citedPath: 'src/lib.rs', hash }, citedSources, workspaceRoot: '/repo', hideRoots, unavailableFacts: [] })?.frames[0]?.source?.name // => 'src/lib.rs'
 */
export function buildRustStopSnapshot(
  input: RustStopSnapshotInput,
): ReplayDebugSnapshot | undefined {
  try {
    const text = verifiedSourceText(input)
    if (text === undefined) return undefined
    const snapshot = snapshotOf(input, text)
    // A snapshot the history's schema refuses would fail the whole history; the stop is then stored without one instead.
    return snapshot && replayDebugSnapshotSchema.safeParse(snapshot).success
      ? snapshot
      : undefined
  } catch {
    // The stop is published without a snapshot rather than failing the live run.
    return undefined
  }
}
