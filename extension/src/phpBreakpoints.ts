import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  type DbgpConnection,
  type DbgpPlace,
  DbgpRefusal,
} from './dbgpConnection'
import type { OneBasedLine, StopIndex } from './domainTypes'
import { type BreakpointPlace, EditorBreakpoints } from './editorBreakpoints'
import type { PhpDebugTarget } from './phpDebugTypes'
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
  /** Xdebug's sentence when it did not take the breakpoint. */
  refusal?: string
}

/** A breakpoint that stands where PHP paused. */
export type PhpHit = { breakpointId: number; declaredStopIndex?: StopIndex }

const NOT_PLAIN = "Codebook's PHP debugger takes plain breakpoints only."
const NOT_LOADED = 'PHP names its line when it loads the file.'
const WHILE_RUNNING = 'PHP takes this breakpoint at its next pause.'

/** Hands a line to a paused process. @returns What its Xdebug calls the breakpoint; nothing when it refuses it, and the line then keeps why. */
async function handTo(
  connection: DbgpConnection,
  line: PhpLine,
): Promise<string | undefined> {
  try {
    return await connection.setBreakpoint(line.path, line.line)
  } catch (error) {
    if (!(error instanceof DbgpRefusal)) throw error
    line.refusal = error.message
    return undefined
  }
}

/**
 * The editor's breakpoints of one run, and what each PHP process made of them.
 *
 * Why it exists: every process of the run has breakpoints of its own, one for each line, and takes a change only at a pause, while the editor knows a list for each address of a file. A declared stop is the plain breakpoint on its line under the file's real path, as {@link LldbSessionGate} has it; what the learner sets or takes out under another address is theirs. A stop was checked with PHP before the learner was asked, so it is told as bound at once; when PHP loads another text of its file after all, it is taken back instead of pausing at code nobody checked.
 * Used by {@link PhpDebugServer}.
 *
 * @example
 * const breakpoints = new PhpBreakpoints([{ index: 0, realPath: '/shop/src/Cart.php', line: 12 }], () => false)
 * breakpoints.set('/shop/src/Cart.php', [{ line: 12 }], false) // => [{ id: 1, verified: true, line: 12 }]
 * await breakpoints.applyTo(connection)
 * breakpoints.hitsAt({ path: '/shop/src/Cart.php', line: 12 }) // => [{ breakpointId: 1, declaredStopIndex: 0 }]
 */
export class PhpBreakpoints {
  private readonly editors = new EditorBreakpoints<PhpLine>()
  /** Which declared stop a breakpoint is, by its id in the editor; none of the learner's stands here. */
  private readonly stopOfId = new Map<number, number>()
  /** Stops the learner took out; a later breakpoint on the line is the learner's own, as the editor's gate has it. */
  private readonly withdrawnStops = new Set<number>()
  /** What each process's Xdebug calls the breakpoint of a line. */
  private readonly namesIn = new WeakMap<DbgpConnection, Map<PhpLine, string>>()

  constructor(
    private readonly declared: PhpDebugTarget['stops'],
    private readonly hasChanged: PhpDebugTarget['hasChanged'],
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
      if (!isPlainBreakpoint(breakpoint)) return NOT_PLAIN
      const { line } = breakpoint
      return { path, line, boundLine: line, isBound: false }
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

  /**
   * Hands a paused process every change since its last pause: the new breakpoints, and those that are gone.
   * @returns What the editor has to hear: the breakpoints Xdebug refused, each with why. The process goes on without them.
   */
  async applyTo(
    connection: DbgpConnection,
  ): Promise<DebugProtocol.Breakpoint[]> {
    const names = this.namesIn.get(connection) ?? new Map<PhpLine, string>()
    this.namesIn.set(connection, names)
    const wanted = this.editors.places.filter(
      (line) => this.pausingIdsOn(line).length > 0,
    )
    for (const [line, name] of names)
      if (!wanted.includes(line)) {
        await connection.removeBreakpoint(name)
        names.delete(line)
      }
    const refused: DebugProtocol.Breakpoint[] = []
    for (const line of wanted) {
      if (names.has(line)) continue
      const name = await handTo(connection, line)
      if (name !== undefined) names.set(line, name)
      else
        for (const id of this.editors.idsOn(line))
          refused.push(this.answerOf(id, line, false))
    }
    return refused
  }

  /**
   * Takes the line a process named for a breakpoint when it loaded the file.
   * @param connection - The process.
   * @param name - What its Xdebug calls the breakpoint.
   * @param boundLine - The line PHP put it on.
   * @returns What the editor has to hear, nothing when it knows. A declared stop whose file changed is not `verified` any more and says why.
   */
  resolved(
    connection: DbgpConnection,
    name: string,
    boundLine: OneBasedLine,
  ): DebugProtocol.Breakpoint[] {
    const names = [...(this.namesIn.get(connection) ?? [])]
    const line = names.find(([, known]) => known === name)?.[0]
    if (!line) return []
    // One that is lost already was told so.
    const ids = this.pausingIdsOn(line)
    const isKnown = line.isBound && line.boundLine === boundLine
    line.isBound = true
    line.boundLine = boundLine
    if (ids.some((id) => this.stopOfId.has(id)))
      line.whyStopLost = this.whyStopLostIn(line, boundLine)
    return (
      ids
        // A declared stop was told as bound from the start, so only its loss is news.
        .filter((id) =>
          this.stopOfId.has(id) ? line.whyStopLost !== undefined : !isKnown,
        )
        .map((id) => this.answerOf(id, line, false))
    )
  }

  /** Says why a declared stop cannot stand in the text a process loaded, if so. */
  private whyStopLostIn(
    { path, line }: PhpLine,
    boundLine: OneBasedLine,
  ): string | undefined {
    if (boundLine !== line)
      return `Line ${line} holds no code PHP can pause on any more: the file changed after Codebook checked it. This stop is not shown.`
    return this.hasChanged(path)
      ? `${basename(path)} changed after Codebook checked it, so line ${line} can hold other code now. This stop is not shown.`
      : undefined
  }

  /** The breakpoints that stand where PHP paused, a declared stop first; none for a place without a file. */
  hitsAt({ path, line }: DbgpPlace): PhpHit[] {
    if (path === undefined) return []
    return (
      this.editors.places
        .filter((place) => place.boundLine === line)
        // PHP keeps the name a program loaded a file by, and macOS finds `Cart.php` for `cart.php` too.
        .filter((place) => isSameExistingFile(path, place.path))
        .flatMap((place) => this.pausingIdsOn(place))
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
    )
  }

  /** Notes which breakpoint of a request is which declared stop, and which stops of the file the request does not have any more. */
  private takeStops(
    address: string,
    asked: readonly DebugProtocol.SourceBreakpoint[],
    ids: readonly number[],
  ): void {
    for (const { index, line, realPath } of this.declared) {
      if (realPath !== address) continue
      const id = ids[plainEntryPosition(asked, line)]
      if (id === undefined) this.withdrawnStops.add(index)
      else if (!this.withdrawnStops.has(index)) this.stopOfId.set(id, index)
    }
  }

  /** The breakpoints on a line that can pause there. */
  private pausingIdsOn(line: PhpLine): number[] {
    return this.editors
      .idsOn(line)
      .filter((id) => this.whyLost(id, line) === undefined)
  }

  /** Why a breakpoint pauses nowhere, if so. */
  private whyLost(
    id: number,
    { path, line, whyStopLost, refusal }: PhpLine,
  ): string | undefined {
    if (refusal !== undefined)
      return `PHP's Xdebug did not take the breakpoint on line ${line} of ${basename(path)}: ${refusal}. Nothing pauses for it.`
    return this.stopOfId.has(id) ? whyStopLost : undefined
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
