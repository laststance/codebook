import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  type DbgpConnection,
  type DbgpPlace,
  DbgpRefusal,
} from './dbgpConnection'
import type { OneBasedLine, StopIndex } from './domainTypes'
import { type BreakpointPlace, EditorBreakpoints } from './editorBreakpoints'
import type { PhpSessionTarget, PlaceInFile } from './phpDebugTypes'
import { isPlainBreakpoint } from './utils/isPlainBreakpoint'
import { isSameExistingFile } from './utils/isSameExistingFile'
import { plainEntryPosition } from './utils/lldbSessionGate'
import { realPathOf } from './utils/realPathOf'

/** A line with a breakpoint, and what PHP made of it. Xdebug takes one breakpoint for each line of a file and refuses a second one. */
type PhpLine = BreakpointPlace & {
  /** Where PHP put the breakpoint; the asked line until PHP says. */
  boundLine: OneBasedLine
  /** Whether PHP named its line. */
  isBound: boolean
  /** Why a declared stop pauses nowhere on this line any more: a process loaded another text than Codebook checked. */
  whyStopLost?: string
  /** Where PHP may run the line besides its own file: a copy that a library made of it. */
  copies: readonly PlaceInFile[]
}

/** A place where a process has to pause, and the breakpoints of the editor that want it, by their ids. */
type WantedPlace = { place: PlaceInFile; ids: readonly number[] }

/** The breakpoints one process was asked to take, each under the name of its place ({@link nameOf}), and what its Xdebug calls it, without a name when it refused it. */
type TakenPlaces = Map<string, WantedPlace & { id?: string }>

/** A breakpoint that stands where PHP paused. */
export type PhpHit = { breakpointId: number; declaredStopIndex?: StopIndex }

/** Tells whether a hit is one of a declared stop, not of the learner's own breakpoint. Called by both debuggers of PHP. @example isDeclaredHit({ breakpointId: 1 }) // => false */
export function isDeclaredHit(hit: PhpHit): hit is Required<PhpHit> {
  return hit.declaredStopIndex !== undefined
}

const NOT_PLAIN = "Codebook's PHP debugger takes plain breakpoints only."
const NOT_LOADED = 'PHP names its line when it loads the file.'
const WHILE_RUNNING = 'PHP takes this breakpoint at its next pause.'

/** Names a place, so that two breakpoints on one line of one file are known as one: Xdebug refuses a second one. */
const nameOf = ({ path, line }: PlaceInFile): string => `${line} ${path}`

/** Every place where a breakpoint of the editor has to stand: its own line, and that line in each copy. */
const placesOf = ({ path, line, copies }: PhpLine): PlaceInFile[] => [
  { path, line },
  ...copies,
]

/** Hands a place to a paused process. @returns What its Xdebug calls the breakpoint, or its sentence when it refuses it. */
async function handTo(
  connection: DbgpConnection,
  { path, line }: PlaceInFile,
): Promise<{ id?: string; refusal?: string }> {
  try {
    return { id: await connection.setBreakpoint(path, line) }
  } catch (error) {
    if (!(error instanceof DbgpRefusal)) throw error
    return { refusal: error.message }
  }
}

/**
 * The editor's breakpoints of one run, and what each PHP process made of them.
 *
 * Why it exists: every process of the run has breakpoints of its own, one for each line, and takes a change only at a pause, while the editor knows a list for each address of a file. A declared stop is the plain breakpoint on its line under the file's real path, as {@link LldbSessionGate} has it; what the learner sets or takes out under another address is theirs. A stop was checked with PHP before the learner was asked, so it is told as bound at once; when PHP loads another text of its file after all, it is taken back instead of pausing at code nobody checked. Where a library runs a copy of a file ({@link PhpRunningCopies}), a breakpoint stands in the copy as well, and a pause there counts as one in the file as long as the copy holds its code.
 * Used by {@link PhpSessionServer}.
 *
 * @example
 * const breakpoints = new PhpBreakpoints({ stops: [{ index: 0, realPath: '/shop/src/Cart.php', line: 12 }], hasChanged: () => false })
 * breakpoints.set('/shop/src/Cart.php', [{ line: 12 }], false) // => [{ id: 1, verified: true, line: 12 }]
 * await breakpoints.applyTo(connection, console.log)
 * breakpoints.hitsAt({ path: '/shop/src/Cart.php', line: 12 }) // => [{ breakpointId: 1, declaredStopIndex: 0 }]
 */
export class PhpBreakpoints {
  private readonly editors = new EditorBreakpoints<PhpLine>()
  /** Which declared stop a breakpoint is, by its id in the editor; none of the learner's stands here. */
  private readonly stopOfId = new Map<number, number>()
  /** Stops the learner took out; a later breakpoint on the line is the learner's own, as the editor's gate has it. */
  private readonly withdrawnStops = new Set<number>()
  /** Which stop a breakpoint of the learner stands for: the plain one they set on its line after they took it out. */
  private readonly standInOfId = new Map<number, StopIndex>()
  /** Stops that were shown or given up; nothing stands for them any more. */
  private readonly settledStops = new Set<StopIndex>()
  /** Stops that were shown or given up: no process gets them any more, and one that has them still runs over them. */
  private readonly retiredStops = new Set<number>()
  /** Stops that one process runs over from now on, by its connection. */
  private readonly passedStops = new WeakMap<DbgpConnection, Set<StopIndex>>()
  /** What each process has of them. */
  private readonly takenIn = new WeakMap<DbgpConnection, TakenPlaces>()

  /**
   * @param target - The declared stops, whether the file of one holds another text now, and which files run as copies.
   * @param whyNoneOfLearners - The sentence for a breakpoint of the learner's own in a run that pauses at the declared stops only; without it such a breakpoint pauses as every other.
   */
  constructor(
    private readonly target: Pick<
      PhpSessionTarget,
      'stops' | 'hasChanged' | 'copies'
    >,
    private readonly whyNoneOfLearners?: string,
  ) {}

  /**
   * Replaces the breakpoints of one address of a file.
   * @param address - The file as the editor names it.
   * @param asked - Every breakpoint the editor has there.
   * @param isPhpRunning - Whether PHP runs now and takes a new one later.
   * @returns The answer to `setBreakpoints`, one for each asked one.
   */
  set(
    address: string,
    asked: readonly DebugProtocol.SourceBreakpoint[],
    isPhpRunning: boolean,
  ): DebugProtocol.Breakpoint[] {
    const path = realPathOf(address) ?? address
    const known = new Set(this.editors.places)
    const taken = this.editors.replace(address, asked, (breakpoint) => {
      if (!isPlainBreakpoint(breakpoint))
        return this.whyNoneOfLearners ?? NOT_PLAIN
      const { line } = breakpoint
      const copies = this.target.copies?.copiesOf(path, line) ?? []
      return { path, line, boundLine: line, isBound: false, copies }
    })
    this.takeStops(
      address,
      asked,
      taken.map(({ id }) => id),
    )
    return taken.map((breakpoint, index) =>
      'refusal' in breakpoint
        ? {
            id: breakpoint.id,
            verified: false,
            line: asked[index]?.line,
            message: breakpoint.refusal,
          }
        : this.answerOf(
            breakpoint.id,
            breakpoint.place,
            isPhpRunning && !known.has(breakpoint.place),
          ),
    )
  }

  /** Takes a declared stop back from every process: each gets rid of it at its next pause, and whoever hits it before is told so ({@link PhpBreakpoints.isRetired}). */
  retire(stopIndex: StopIndex): void {
    this.retiredStops.add(stopIndex)
    this.settle(stopIndex)
  }

  /** Takes a declared stop back from one process alone, when it goes on: its request is not the one the stop waits for, however often it runs the line. Called by {@link PhpRequestDebugServer}. */
  pass(connection: DbgpConnection, stopIndex: StopIndex): void {
    const passed = this.passedStops.get(connection) ?? new Set<StopIndex>()
    this.passedStops.set(connection, passed.add(stopIndex))
  }

  /** Notes that a declared stop was shown: what the learner has on its line is theirs alone from now on. Called by {@link PhpDebugServer}, whose processes go on having the stop. */
  settle(stopIndex: StopIndex): void {
    this.settledStops.add(stopIndex)
  }

  /**
   * Finds the stops that breakpoints of the learner stand for: ones they took out and whose line they marked again. Such a breakpoint is theirs wherever it pauses, and where a stop counts it is the stop's first pause as well.
   * Called by both debuggers of PHP for a place where a stop counts.
   * @param hits - The breakpoints there ({@link PhpBreakpoints.hitsAt}).
   * @returns The stops, each by the id it had first, which is the one the editor's gate knows it by.
   * @example breakpoints.stopsMarkedAgain([{ breakpointId: 2 }]) // => [{ breakpointId: 1, declaredStopIndex: 0 }]
   */
  stopsMarkedAgain(hits: readonly PhpHit[]): Required<PhpHit>[] {
    const marked = hits.map(({ breakpointId }) => this.standInFor(breakpointId))
    return [...this.stopOfId]
      .filter(([, stopIndex]) => marked.includes(stopIndex))
      .filter(([, stopIndex]) => this.isAsChecked(stopIndex))
      .map(([breakpointId, declaredStopIndex]) => ({
        breakpointId,
        declaredStopIndex,
      }))
  }

  /** Whether a stop's file still holds the text Codebook checked. PHP does not tell which text it loaded, and nobody asked while the line was the learner's. */
  private isAsChecked(stopIndex: StopIndex): boolean {
    return this.target.stops.some(
      ({ index, realPath }) =>
        index === stopIndex && !this.target.hasChanged(realPath),
    )
  }

  /** The stop a breakpoint of the learner stands for, while it waits for its pause. */
  private standInFor(id: number): StopIndex | undefined {
    const stopIndex = this.standInOfId.get(id)
    return stopIndex === undefined || this.settledStops.has(stopIndex)
      ? undefined
      : stopIndex
  }

  /** Whether a declared stop pauses nobody any more. */
  isRetired(stopIndex: StopIndex | undefined): boolean {
    return stopIndex !== undefined && this.retiredStops.has(stopIndex)
  }

  /** The places where one process has to pause now, each under its name. */
  private wantedIn(connection: DbgpConnection): Map<string, WantedPlace> {
    const wanted = new Map<string, WantedPlace>()
    for (const line of this.editors.places) {
      const ids = this.pausingIdsOn(line).filter((id) =>
        this.isWantedIn(connection, id),
      )
      if (ids.length === 0) continue
      for (const place of placesOf(line)) {
        const known = wanted.get(nameOf(place))?.ids ?? []
        wanted.set(nameOf(place), { place, ids: [...known, ...ids] })
      }
    }
    return wanted
  }

  /**
   * Hands a paused process every change since its last pause: the new breakpoints, and those that are gone.
   * @param tell - Hears what the learner has to read: a sentence for each place this process does not take. It goes on without them. Another process may take them, and one place of a breakpoint may be taken and its copy not, so nothing is concluded from a refusal.
   */
  async applyTo(
    connection: DbgpConnection,
    tell: (sentence: string) => void,
  ): Promise<void> {
    const taken: TakenPlaces = this.takenIn.get(connection) ?? new Map()
    this.takenIn.set(connection, taken)
    const wanted = this.wantedIn(connection)
    for (const [name, { id, ids }] of taken) {
      // A breakpoint set since then is new also where this process has one: its Xdebug names the line of a new one alone.
      if (wanted.get(name)?.ids.every((wantedId) => ids.includes(wantedId)))
        continue
      if (id !== undefined) await connection.removeBreakpoint(id)
      taken.delete(name)
    }
    for (const [name, { place, ids }] of wanted) {
      // One that this process refused is not asked for again at each of its pauses.
      if (taken.has(name)) continue
      const { id, refusal } = await handTo(connection, place)
      taken.set(name, { id, place, ids })
      if (refusal !== undefined)
        tell(
          `PHP's Xdebug did not take the breakpoint on line ${place.line} of ${basename(place.path)}: ${refusal}. This PHP process runs past that line.`,
        )
    }
  }

  /**
   * Takes the line a process named for a breakpoint when it loaded the file.
   * @param connection - The process.
   * @param id - What its Xdebug calls the breakpoint.
   * @param boundLine - The line PHP put it on.
   * @returns What the editor has to hear, nothing when it knows. A declared stop whose file changed is not `verified` any more and says why.
   */
  resolved(
    connection: DbgpConnection,
    id: string,
    boundLine: OneBasedLine,
  ): DebugProtocol.Breakpoint[] {
    const taken = [...(this.takenIn.get(connection)?.values() ?? [])]
    const place = taken.find((known) => known.id === id)?.place
    if (!place) return []
    const bound = { path: place.path, line: boundLine }
    return this.editors.places
      .filter((line) =>
        placesOf(line).some((own) => nameOf(own) === nameOf(place)),
      )
      .flatMap((line) => this.bind(line, this.placeIn(line, bound)))
  }

  /** Where a place in the file of a breakpoint, or in a copy of it, stands in the file; nothing for a copy that holds other code. */
  private placeIn(
    { path }: PhpLine,
    place: PlaceInFile,
  ): OneBasedLine | undefined {
    // PHP keeps the name a program loaded a file by, and macOS finds `Cart.php` for `cart.php` too.
    if (isSameExistingFile(place.path, path)) return place.line
    const written = this.target.copies?.sourceOf(place)
    return written?.path === path ? written.line : undefined
  }

  /** Notes on which line of its file a breakpoint stands, or that PHP runs other code than the file holds. @returns What the editor has to hear. */
  private bind(
    line: PhpLine,
    boundLine: OneBasedLine | undefined,
  ): DebugProtocol.Breakpoint[] {
    // One that is lost already was told so.
    const ids = this.pausingIdsOn(line)
    // Without a line there is nothing to tell of a breakpoint of the learner's: it waits on.
    const isKnown =
      boundLine === undefined || (line.isBound && line.boundLine === boundLine)
    if (boundLine !== undefined) {
      line.isBound = true
      line.boundLine = boundLine
    }
    if (ids.some((id) => this.pausesAsStop(id)))
      line.whyStopLost = this.whyStopLostIn(line, boundLine)
    return (
      ids
        // A declared stop was told as bound from the start, so only its loss is news.
        .filter(
          (id) =>
            (this.pausesAsStop(id) && line.whyStopLost !== undefined) ||
            (!this.stopOfId.has(id) && !isKnown),
        )
        .map((id) => this.answerOf(id, line, false))
    )
  }

  /** Says why a declared stop cannot stand in the text a process loaded, if so. */
  private whyStopLostIn(
    { path, line }: PhpLine,
    boundLine: OneBasedLine | undefined,
  ): string | undefined {
    if (boundLine === undefined)
      return `The application runs a copy of ${basename(path)} that holds other code than the file, so line ${line} cannot be shown as it runs. This stop is not shown.`
    if (boundLine !== line)
      return `Line ${line} holds no code PHP can pause on any more: the file changed after Codebook checked it. This stop is not shown.`
    return this.target.hasChanged(path)
      ? `${basename(path)} changed after Codebook checked it, so line ${line} can hold other code now. This stop is not shown.`
      : undefined
  }

  /** The breakpoints that stand where PHP paused, a declared stop first; none for a place without a file. */
  hitsAt({ path, line }: DbgpPlace): PhpHit[] {
    if (path === undefined) return []
    return this.editors.places
      .filter((own) => this.placeIn(own, { path, line }) === own.boundLine)
      .flatMap((own) => this.pausingIdsOn(own))
      .map((breakpointId): PhpHit => {
        const declaredStopIndex = this.stopOfId.get(breakpointId)
        return {
          breakpointId,
          ...(declaredStopIndex === undefined ? {} : { declaredStopIndex }),
        }
      })
      .toSorted(
        (left, right) =>
          Number(left.declaredStopIndex === undefined) -
          Number(right.declaredStopIndex === undefined),
      )
  }

  /** Notes which breakpoint of a request is which declared stop, and which stops of the file the request does not have any more. */
  private takeStops(
    address: string,
    asked: readonly DebugProtocol.SourceBreakpoint[],
    ids: readonly number[],
  ): void {
    for (const { index, line, realPath } of this.target.stops) {
      if (realPath !== address) continue
      const id = ids[plainEntryPosition(asked, line)]
      if (id === undefined) this.withdrawnStops.add(index)
      else if (this.withdrawnStops.has(index)) this.standInOfId.set(id, index)
      else this.stopOfId.set(id, index)
    }
  }

  /** Whether a process gets a breakpoint: every one of the learner's, and a declared stop until it is retired or that process ran over it. */
  private isWantedIn(connection: DbgpConnection, id: number): boolean {
    const stopIndex = this.stopOfId.get(id) ?? this.standInFor(id)
    return (
      stopIndex === undefined ||
      !(
        this.isRetired(stopIndex) ||
        this.passedStops.get(connection)?.has(stopIndex)
      )
    )
  }

  /** The breakpoints on a line that can pause there, in a process that takes them. */
  private pausingIdsOn(line: PhpLine): number[] {
    return this.editors
      .idsOn(line)
      .filter((id) => this.whyLost(id, line) === undefined)
  }

  /** Why no process gets a breakpoint, if so. */
  private whyLost(id: number, { whyStopLost }: PhpLine): string | undefined {
    return this.pausesAsStop(id) ? whyStopLost : this.whyNoneOfLearners
  }

  /** Whether a breakpoint pauses for a declared stop alone, so that it is lost with it: the stop's own one, and in a run without breakpoints of the learner's the one they set on its line again. */
  private pausesAsStop(id: number): boolean {
    return (
      this.stopOfId.has(id) ||
      (this.whyNoneOfLearners !== undefined &&
        this.standInFor(id) !== undefined)
    )
  }

  private answerOf(
    id: number,
    place: PhpLine,
    waitsForPause: boolean,
  ): DebugProtocol.Breakpoint {
    const lost = this.whyLost(id, place)
    if (lost !== undefined)
      return { id, verified: false, line: place.line, message: lost }
    const line = place.boundLine
    if (place.isBound || this.stopOfId.has(id))
      return { id, verified: true, line }
    const message = waitsForPause ? WHILE_RUNNING : NOT_LOADED
    return { id, verified: false, line, message }
  }
}
