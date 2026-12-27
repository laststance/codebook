import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  PHP_REPLAY_MAX_DEPTH,
  PHP_REPLAY_TOP_FRAMES,
  REPLAY_DEBUG_MAX_FRAMES,
  REPLAY_DEBUG_TEXT_LIMIT_CHARS,
} from '../constants'
import type { PhpFrame, ShownPhpVariable } from '../phpDebugTypes'
import type { PhpRunMask } from '../phpTestRuntimeTypes'
import {
  type ReplayDebugSnapshot,
  replayDebugSnapshotSchema,
} from '../replayDebugSchemas'

import { PhpReaderFailure } from './askPhpReader'
import { callerFrameOf, shownText } from './buildRustStopSnapshot'
import { cutTextToLength } from './cutTextToLength'
import type { MissingFact } from './readStopFacts'
import { recordedPath } from './recordedPath'
import { RecordedStopVariables } from './recordedStopVariables'

const CALLER_VALUES_NOT_RECORDED =
  'Values were recorded for the paused function only.'
/** What a value says of whose members none is in the replay. */
const MEMBERS_NOT_RECORDED = 'Its members were not recorded.'
/** A file of Composer's packages, wherever the project keeps them. */
const VENDOR_PATH = /(?:^|\/)vendor\//

/** The variables of the paused function as the editor shows them, or why they could not be read. */
export type PhpLocals = { variables: ShownPhpVariable[]; unavailable?: string }

/** Says how many of a value's members were recorded. The last row of a page can stand for many more. Called by {@link MemberRecorder}. */
const membersNote = (kept: number): string =>
  kept === 0
    ? MEMBERS_NOT_RECORDED
    : `Only its first ${kept} members were recorded.`

/** Records values and, level by level, what stands in them, so a deep value never takes the place of its neighbour. Used by {@link recordValues}. */
class MemberRecorder {
  readonly recorded = new RecordedStopVariables()
  /** What each value gave when it was opened; a value is asked for its members once. */
  private readonly opened = new Map<ShownPhpVariable, ShownPhpVariable[]>()

  /** Opens the recorded ones among some values and records their first members. @returns All members, recorded or not. */
  async open(
    variables: readonly ShownPhpVariable[],
  ): Promise<ShownPhpVariable[]> {
    const members: ShownPhpVariable[] = []
    for (const variable of variables)
      if (variable.open && this.recorded.has(variable))
        members.push(...(await this.membersOf(variable, variable.open)))
    return members
  }

  private async membersOf(
    variable: ShownPhpVariable,
    open: NonNullable<ShownPhpVariable['open']>,
  ): Promise<ShownPhpVariable[]> {
    const known = this.opened.get(variable)
    if (known) return known
    let members: ShownPhpVariable[] = []
    try {
      members = await open()
      this.recorded.addChildren(variable, members, membersNote)
    } catch (error) {
      if (!(error instanceof PhpReaderFailure)) throw error
      this.recorded.note(
        variable,
        `Its members could not be read: ${error.message}.`,
      )
    }
    this.opened.set(variable, members)
    return members
  }

  /** Says of the values at the last level that something stands in them. */
  noteUnopened(variables: readonly ShownPhpVariable[]): void {
    for (const variable of variables)
      if (variable.open) this.recorded.note(variable, MEMBERS_NOT_RECORDED)
  }
}

/** Records what the article asks for with its members, then `$this` and the other variables, as far as there is room. Called by {@link buildPhpStopSnapshot}. */
async function recordValues(
  locals: PhpLocals,
  declared: readonly ShownPhpVariable[],
): Promise<{
  scopes: ReplayDebugSnapshot['frames'][number]['scopes']
  variables: ReplayDebugSnapshot['variables']
}> {
  // One path can be asked for by its value and by its type. A declared variable is recorded where the editor shows it; only a member needs a place of its own.
  const byPath = new Map(declared.map((variable) => [variable.name, variable]))
  const wanted = [...byPath].map(
    ([path, variable]) =>
      locals.variables.find(({ name }) => name === path) ?? variable,
  )
  const beside = wanted.filter(
    (variable) => !locals.variables.includes(variable),
  )
  const members = new MemberRecorder()
  const { recorded } = members
  recorded.add(wanted)
  await members.open(wanted)
  // PHP lists `$this` first.
  recorded.add(locals.variables)
  let level = [...new Set([...wanted, ...locals.variables])]
  for (let depth = 1; depth < PHP_REPLAY_MAX_DEPTH; depth++)
    level = await members.open(level)
  members.noteUnopened(level)
  const scopes = [recorded.scope({ name: 'Locals', ...locals })]
  if (beside.length > 0)
    scopes.push(recorded.scope({ name: 'Declared values', variables: beside }))
  return { scopes, variables: recorded.list }
}

/** Says how many frames a replay leaves out. @example leftOutNote(1, 'below vendor/') // => '1 frame below vendor/ was left out.' */
const leftOutNote = (count: number, place: string): string =>
  `${count} ${count === 1 ? 'frame' : 'frames'} ${place} ${count === 1 ? 'was' : 'were'} left out.`

/** Picks the frames a replay keeps: the first ones, and below them the project's own, the last of them always: it is the test, also under seventy frames of a framework or of the project itself. Called by {@link buildPhpStopSnapshot}. */
function keptFrames(frames: readonly PhpFrame[]): {
  kept: PhpFrame[]
  notes: string[]
} {
  const below = frames.slice(PHP_REPLAY_TOP_FRAMES)
  const own = below.filter(({ isDependency }) => !isDependency)
  const places = REPLAY_DEBUG_MAX_FRAMES - PHP_REPLAY_TOP_FRAMES
  const keptOwn =
    own.length > places ? [...own.slice(0, places - 1), ...own.slice(-1)] : own
  const leftOut = below.filter(({ isDependency }) => isDependency)
  const place = leftOut.every(({ path }) => path && VENDOR_PATH.test(path))
    ? 'below vendor/'
    : 'below vendor/ or outside the project'
  const ownLeftOut = own.length - keptOwn.length
  return {
    kept: [...frames.slice(0, PHP_REPLAY_TOP_FRAMES), ...keptOwn],
    notes: [
      ...(leftOut.length > 0 ? [leftOutNote(leftOut.length, place)] : []),
      ...(ownLeftOut > 0
        ? [leftOutNote(ownLeftOut, 'of the project above the last one')]
        : []),
    ],
  }
}

/** A frame as the shared builder of callers takes one. Called by {@link buildPhpStopSnapshot}. */
const debugFrameOf = ({
  level,
  name,
  line,
  path,
}: PhpFrame): DebugProtocol.StackFrame => ({
  id: level,
  name,
  line,
  column: 1,
  ...(path === undefined ? {} : { source: { path } }),
})

/**
 * Builds the replay of a declared stop from what the paused PHP tells.
 * Called by {@link readPhpStop} while a history records the run.
 * @param input - The whole stack, the variables as Codebook shows them, what the article asks for, the cited text the line belongs to, and the run's mask.
 * @returns A snapshot that passes {@link replayDebugSnapshotSchema}, or `undefined` without a frame; the stop is then stored without one.
 * @example (await buildPhpStopSnapshot(input))?.frames[0]?.scopes.map(({ name }) => name) // => ['Locals', 'Declared values']
 */
export async function buildPhpStopSnapshot(input: {
  frames: readonly PhpFrame[]
  locals: PhpLocals
  declared: readonly ShownPhpVariable[]
  source: { path: string; hash: string; text: string }
  missing: readonly MissingFact[]
  workspaceRoot: string
  mask: PhpRunMask
}): Promise<ReplayDebugSnapshot | undefined> {
  const { kept, notes } = keptFrames(input.frames)
  const [top, ...callers] = kept
  if (!top) return undefined
  const hideRoots = (text: string): string => input.mask.hide(text)
  const { scopes, variables } = await recordValues(input.locals, input.declared)
  const { path, hash, text } = input.source
  return replayDebugSnapshotSchema.safeParse({
    version: 1,
    frames: [
      {
        name: shownText(top.name, hideRoots),
        line: top.line,
        column: 1,
        source: {
          text,
          hash,
          line: top.line,
          name: recordedPath(path, (name) => input.mask.hidePath(name)),
        },
        scopes,
      },
      ...callers.map((frame) => ({
        // A file has the same path here as where it is cited, so only the private folders are hidden in it.
        ...callerFrameOf(debugFrameOf(frame), {
          workspaceRoot: input.workspaceRoot,
          hideRoots: (path) => input.mask.hidePath(path),
        }),
        name: shownText(frame.name, hideRoots),
      })),
    ],
    variables,
    limitations: [
      ...(callers.length > 0 ? [CALLER_VALUES_NOT_RECORDED] : []),
      ...notes,
      ...input.missing.map(({ fact, why }) =>
        cutTextToLength(
          `Required fact ${fact} ${why}.`,
          REPLAY_DEBUG_TEXT_LIMIT_CHARS,
        ),
      ),
    ],
  }).data
}
