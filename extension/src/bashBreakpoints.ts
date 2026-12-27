import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  type BashFrameFile,
  BashSourceReads,
  type BashStopDoubt,
  readBashFile,
} from './bashSourceReads'
import type { OneBasedLine } from './domainTypes'
import { type BreakpointPlace, EditorBreakpoints } from './editorBreakpoints'
import type { BashFileReport, BashStopReport } from './pausedBashShell'
import { sha256 } from './runtimeSupport/utils/sha256'
import { compareBashCommand } from './utils/compareBashCommand'
import { describeBashLine } from './utils/describeBashLine'
import { isPlainBreakpoint } from './utils/isPlainBreakpoint'
import { shellKindOfPath } from './utils/isShellSource'
import { bashCommandForm, readBashCommands } from './utils/readBashCommands'
import { realPathOf } from './utils/realPathOf'
import { type BashLine, scanBashLines } from './utils/scanBashLines'

/** A command with a breakpoint as it stands in its file; its `line` is where it begins, which the editor shows. */
type PlacedCommand = BreakpointPlace & {
  /** Every line Bash may report the command on. */
  readonly firstLine: OneBasedLine
  readonly lastLine: OneBasedLine
  /** The first command the line paused with; the line's other commands do not pause. */
  command?: string
  /** Whether it has paused, with that command or in a trap handler: it is not lost because other code runs under its number later. */
  hasPaused?: boolean
}

/** A Bash file with its lines read once. */
type BashSource = {
  readonly hash: string
  readonly rows: string[]
  /** `undefined` when the reading did not end clean and says nothing. */
  readonly lines: BashLine[] | undefined
}

/** A frame of a stop, with its file when it is known which text of which file ran. */
export type LocatedBashFrame = {
  name: string
  path?: string
  line: OneBasedLine
}

/** The breakpoints of a line a shell reached, their place, and the stack. */
export type BashHit = {
  /** More than one when the learner has a breakpoint there too, inside the line or under another address of the file. */
  breakpointIds: number[]
  path: string
  line: OneBasedLine
  frames: LocatedBashFrame[]
}

/** A breakpoint that may have been reached: its command, or the text that ran, is not certain. */
export type BashDecline = {
  path: string
  line: OneBasedLine
  doubt: BashStopDoubt
}

/** The outermost frame's name; also when the script unset `FUNCNAME`. */
const MAIN = 'main'

/** Doubts that leave open whether the line ran at all. */
const MAY_BE_ELSEWHERE: ReadonlySet<BashStopDoubt> = new Set([
  'read-unseen',
  'which-file',
])

/** The files of one stop as they are now, each read once. */
class FilesNow {
  private readonly hashes = new Map<string, string | undefined>()

  /** Whether a file still holds the text Bash read. The editor opens it as it is now, and Bash reads its own script bit by bit. */
  holds({ path, hash }: { path: string; hash: string }): boolean {
    if (!this.hashes.has(path)) {
      const text = readBashFile(path)
      this.hashes.set(path, text === undefined ? undefined : sha256(text))
    }
    return this.hashes.get(path) === hash
  }
}

/** Whether Bash can number other code by the lines of a file: that of an `eval`, of a trap handler, and of a `$( … )` or `<( … )` of several lines. */
function mayRepeatLines({
  hasEvaluated,
  mayRunHandlers,
  isScriptShell,
}: BashStopReport): boolean {
  return hasEvaluated || mayRunHandlers || !isScriptShell
}

/** Whether the `EXIT` trap holds the very command. Bash runs the trap's text under the number of the line the script ended on. */
function standsInExitTrap({
  command,
  exitHandler = '',
}: BashStopReport): boolean {
  const withoutBlanks = (text: string): string => text.replaceAll(/\s+/g, '')
  return withoutBlanks(exitHandler).includes(withoutBlanks(command))
}

/**
 * Whether a report fits another place beside the line it names. Bash 4 and later numbers a handler's text from 1 and goes on naming the command before it; an `ERR` handler, and in 3.2 the first assignment of any, keeps that command's line too. Without `FUNCNAME` nobody knows which function runs.
 */
function fitsTwoPlaces({
  major,
  line,
  frames,
  hasTraps,
  isRepeated,
  trapHandlers,
}: BashStopReport): boolean {
  const isInHandlerRows =
    major > 3 &&
    trapHandlers.some((handler) => line <= handler.split('\n').length)
  const isNameless = frames.length > 1 && frames[0]?.name === undefined
  return isNameless || (hasTraps && isRepeated) || isInHandlerRows
}

/** The one form of a command as Bash prints it. */
function formOf(printed: string): string {
  const command = readBashCommands(printed).commands.at(-1)
  return command ? bashCommandForm(command) : ''
}

/** The start of a function's definition, in either spelling. */
const FUNCTION_HEADER = /^\s*(?:function\s+([^\s()]+)|([^\s()=$'"]+)\s*\(\s*\))/

/** The name of the function whose definition a row begins. @example functionDefinedOn('say() {') // => 'say' */
function functionDefinedOn(row: string): string | undefined {
  const header = FUNCTION_HEADER.exec(row)
  return header?.[1] ?? header?.[2]
}

/** Whether a text names a function; code in a sourced file runs as `source`, which is written `.` too. */
function namesFunction(text: string, name: string | undefined): boolean {
  if (name === undefined) return false
  return (
    text.split(/[^\w.:+-]+/).includes(name) ||
    (name === 'source' && /(?:^|[\s;&|({])\.\s/.test(text))
  )
}

/**
 * The breakpoints of one Bash run and the rule that says whether a reported line is one of them.
 *
 * Why it exists: Bash names a line and a file as the script wrote it, one line per command, and not always the right one. The shell asks only by line number; here the file, its text, the command and the line are compared, and a breakpoint without certain evidence is declined, never shown.
 * Used by {@link BashDebugServer}.
 *
 * @example
 * const breakpoints = new BashBreakpoints({ script: '/repo/check', scriptName: 'check', citedFiles: [] })
 * breakpoints.set('/repo/check', [{ line: 3 }]) // => [{ id: 1, verified: true, line: 3 }]
 */
export class BashBreakpoints {
  private readonly editors = new EditorBreakpoints<PlacedCommand>()
  private readonly sources = new Map<string, BashSource | undefined>()
  private readonly reads: BashSourceReads

  constructor(
    private readonly run: ConstructorParameters<typeof BashSourceReads>[0],
  ) {
    this.reads = new BashSourceReads(run)
  }

  /** Keeps a file a shell has just read; the number it gets stands in the shell's later reports. */
  recordFile(report: BashFileReport): number {
    return this.reads.record(report)
  }

  /** Every line number a shell has to report, between bars: `|3|7|`, or `|` for none. */
  lineTable(): string {
    const lines = new Set<number>()
    for (const { firstLine, lastLine } of this.editors.places)
      for (let line = firstLine; line <= lastLine; line += 1) lines.add(line)
    return `|${[...lines].map((line) => `${line}|`).join('')}`
  }

  /**
   * Replaces the breakpoints of one address of a file; those under another address of it stay.
   * @param address - The file as the editor names it.
   * @param requested - Every breakpoint the editor has there.
   * @returns The answer to `setBreakpoints`, one for each requested one.
   */
  set(
    address: string,
    requested: readonly DebugProtocol.SourceBreakpoint[],
  ): DebugProtocol.Breakpoint[] {
    const path = realPathOf(address) ?? address
    return this.editors
      .replace(address, requested, (breakpoint) => this.place(path, breakpoint))
      .map((breakpoint, index) => {
        const { id } = breakpoint
        return 'refusal' in breakpoint
          ? {
              id,
              verified: false,
              line: requested[index]?.line,
              message: breakpoint.refusal,
            }
          : { id, verified: true, line: breakpoint.place.line }
      })
  }

  /** The place of a breakpoint, or why there is none. */
  private place(
    path: string,
    breakpoint: DebugProtocol.SourceBreakpoint,
  ): PlacedCommand | string {
    const { line } = breakpoint
    if (!isPlainBreakpoint(breakpoint))
      return "Codebook's Bash debugger takes plain breakpoints only."
    // The editor hands every session all breakpoints of the workspace.
    if (shellKindOfPath(path) === 'no') return 'This is no Bash file.'
    const source = this.sourceOf(path)
    if (!source) return 'The file cannot be read.'
    if (!source.lines) return { path, line, firstLine: line, lastLine: line }
    const scanned = source.lines[line - 1]
    const refusal = describeBashLine(line, source.lines)
    if (refusal || scanned?.kind !== 'command')
      return `Codebook cannot pause here: ${refusal ?? 'no command'}.`
    return { path, line, firstLine: line, lastLine: scanned.lastLine }
  }

  /** The text a breakpoint of the file stands in: the article's for a cited file, else the file as it was at its first breakpoint. */
  private sourceOf(path: string): BashSource | undefined {
    if (!this.sources.has(path)) {
      this.reads.watch(path)
      const cited = this.run.citedFiles.find(
        ({ realPath }) => realPath === path,
      )
      const text = cited?.text ?? readBashFile(path)
      this.sources.set(
        path,
        text === undefined
          ? undefined
          : {
              hash: sha256(text),
              rows: text.split(/\r?\n/),
              lines: scanBashLines(text),
            },
      )
    }
    return this.sources.get(path)
  }

  /**
   * Judges a line a shell stopped on. A breakpoint is reached only when two things are certain: the command is that line's, and the file is the text Bash read.
   * @param report - What the shell reported.
   * @returns The breakpoint and the stack; or every breakpoint it may be, with the doubt, when one of the two is not certain; none for a line that is no breakpoint's.
   */
  judge(report: BashStopReport): BashHit | BashDecline[] {
    const [top] = report.frames
    if (!top) return []
    const file = this.fileOf(report, top)
    if ('doubt' in file) return this.declinesOf(top.source, file, report.line)
    const { path } = file
    const placed = this.placedOn(path, report.line)
    // Most reports end here: another file has a breakpoint on a line of this number.
    if (!placed) return []
    const { line } = placed
    const files = new FilesNow()
    if (!this.isTextRead(file, files))
      return [{ path, line, doubt: 'text-changed' }]
    const { frames, isInHandler } = this.callersOf(report, files)
    if (!this.isItsCommand(placed, path, report, isInHandler))
      return placed.hasPaused ? [] : [{ path, line, doubt: 'other-command' }]
    placed.hasPaused = true
    return {
      breakpointIds: this.editors.idsOn(placed),
      path,
      line,
      // A command of several lines is shown where it begins.
      frames: [{ name: top.name ?? MAIN, line, path }, ...frames],
    }
  }

  /**
   * Finds the command a step has come to. It is shown only with the two certainties a breakpoint needs.
   * Called by {@link BashDebugServer} for a report at which the learner's step may end.
   * @param report - What the shell reported.
   * @returns The stack, with the place of the command first; the doubt, when one of the two is not certain; `undefined` at the entry of a function, which Bash reports as a command of its own where nothing runs yet.
   * @example breakpoints.locate(report) // => [{ name: 'greet', line: 4, path: '/repo/hello.sh' }, { name: 'main', line: 9, path: '/repo/hello.sh' }]
   */
  locate(
    report: BashStopReport,
  ): LocatedBashFrame[] | { doubt: BashStopDoubt } | undefined {
    const [top] = report.frames
    if (!top) return undefined
    const file = this.fileOf(report, top)
    if ('doubt' in file) return { doubt: file.doubt }
    const { path } = file
    const files = new FilesNow()
    if (!this.isTextRead(file, files)) return { doubt: 'text-changed' }
    if (this.isFunctionEntry(path, report)) return undefined
    const { frames, isInHandler } = this.callersOf(report, files)
    const line = this.lineOfStep(path, report, isInHandler)
    if (line !== undefined)
      return [{ name: top.name ?? MAIN, line, path }, ...frames]
    return this.beginsFunction(path, report.line, top.name)
      ? undefined
      : { doubt: 'other-command' }
  }

  /** The line on which the command begins that a step has come to, when it is certain. */
  private lineOfStep(
    path: string,
    report: BashStopReport,
    isInHandler: boolean,
  ): number | undefined {
    const place = this.commandAround(path, report.line)
    if (!place || fitsTwoPlaces(report)) return undefined
    const isCertain =
      this.standsOn(place, path, report) ||
      this.isInterrupted(path, report, isInHandler)
    return isCertain ? place.firstLine : undefined
  }

  /**
   * Fills in what Bash 3.2 does not tell: whether a shell is the script's own or that of a `<( … )`. The commands of the latter stand inside its brackets.
   * Called by {@link BashDebugServer} for every report.
   * @param report - What the shell reported; it keeps an answer that Bash gave, and stays open when both fit.
   * @example breakpoints.settleShell(report) // report.isScriptShell === false, at `part` in `read -r x < <(part)`
   */
  settleShell(report: BashStopReport): void {
    const own = report.isScriptShell ?? this.isOutsideBrackets(report)
    report.isScriptShell = own
    if (report.isStartedMeanwhile === undefined && own !== undefined)
      report.isStartedMeanwhile = !own
  }

  private isOutsideBrackets(report: BashStopReport): boolean | undefined {
    const places = report.frames.map((frame, index) =>
      this.sidesOf(report, frame, index),
    )
    if (places.some((sides) => sides.size !== 1)) return undefined
    return places.every((sides) => sides.has('outside'))
  }

  /** Where the command of a frame stands on its line: outside the brackets of a `<( … )`, inside them, or both; nowhere when the line holds no such command. */
  private sidesOf(
    report: BashStopReport,
    frame: BashStopReport['frames'][number],
    index: number,
  ): Set<'inside' | 'outside'> {
    const file = this.fileOf(report, frame)
    if ('doubt' in file) return new Set()
    const rows = this.sourceOf(file.path)?.rows ?? []
    if (!rows.some((row) => /[<>]\(/.test(row))) return new Set(['outside'])
    const line = index === 0 ? report.line : frame.line
    const around = this.commandAround(file.path, line)
    const text = around
      ? rows.slice(around.firstLine - 1, around.lastLine).join('\n')
      : ''
    const called = report.frames[index - 1]?.name
    const isSought = (form: string): boolean =>
      index === 0
        ? form === formOf(report.command)
        : form.split(' ')[0] === called
    return new Set(
      readBashCommands(text)
        .commands.filter((command) => isSought(bashCommandForm(command)))
        .map(({ isNested }) => (isNested ? 'inside' : 'outside')),
    )
  }

  /** Whether Bash reports the entry of a function, under the command that called it, on a line that holds the call too: `say() { echo hi; }; say`. */
  private isFunctionEntry(
    path: string,
    { frames, line, command }: BashStopReport,
  ): boolean {
    const [name] = command.split(/\s/, 1)
    const row = this.sourceOf(path)?.rows[line - 1] ?? ''
    return (
      name !== undefined &&
      name === frames[0]?.name &&
      functionDefinedOn(row) === name
    )
  }

  /** Whether the body of a function begins on a line: beside its name, or on the next row with text. */
  private beginsFunction(
    path: string,
    line: OneBasedLine,
    name: string | undefined,
  ): boolean {
    const rows = this.sourceOf(path)?.rows.slice(0, line) ?? []
    const own = rows.pop() ?? ''
    const header = /^\s*[{(]/.test(own)
      ? rows.findLast((row) => row.trim() !== '')
      : own
    return name !== undefined && functionDefinedOn(header ?? '') === name
  }

  /** Whether a file still holds the text Bash read, and the breakpoints' lines are those of this text. */
  private isTextRead(
    file: { path: string; hash: string },
    files: FilesNow,
  ): boolean {
    return files.holds(file) && file.hash === this.sourceOf(file.path)?.hash
  }

  /** The command a line belongs to, if any; none on line 0, which stands for a line Bash does not tell. Of a file whose reading says nothing, the line itself. */
  private commandAround(
    path: string,
    line: OneBasedLine,
  ): Pick<PlacedCommand, 'firstLine' | 'lastLine'> | undefined {
    const lines = this.sourceOf(path)?.lines
    if (line === 0) return undefined
    if (!lines) return { firstLine: line, lastLine: line }
    const own = lines[line - 1]
    const firstLine = own?.kind === 'inside' ? own.firstLine : line
    const first = lines[firstLine - 1]
    return first?.kind === 'command'
      ? { firstLine, lastLine: first.lastLine }
      : undefined
  }

  /** The frames below the paused one, each with its file when that and its line are certain, and whether a trap handler called one of them. */
  private callersOf(
    report: BashStopReport,
    files: FilesNow,
  ): { frames: LocatedBashFrame[]; isInHandler: boolean } {
    const callers = report.frames.slice(1)
    let isInHandler = false
    const frames = callers.map((caller, index): LocatedBashFrame => {
      const { name = MAIN, line } = caller
      const called = report.frames[index]?.name
      const own = this.fileOf(report, caller)
      const path = 'doubt' in own || !files.holds(own) ? undefined : own.path
      const isHandler = this.isHandlerCall(report, called, line, path)
      isInHandler ||= isHandler
      // Bash numbers the line of a trap handler's call by the handler's own text.
      if (path === undefined || isHandler) return { name, line }
      return this.isCertainCall(report, path, line, called)
        ? { name, line, path }
        : { name, line }
    })
    return { frames, isInHandler }
  }

  /** Whether a function was certainly called on a line of a file. */
  private isCertainCall(
    report: BashStopReport,
    path: string,
    line: OneBasedLine,
    called: string | undefined,
  ): boolean {
    return !mayRepeatLines(report) || this.callsOn(path, line, called)
  }

  /** What was read under the name of a frame's file; the outermost frame is the script's own. */
  private fileOf(
    report: BashStopReport,
    frame: BashStopReport['frames'][number],
  ): BashFrameFile {
    const isScript = frame === report.frames.at(-1)
    return this.reads.fileOf(
      frame.source,
      isScript ? { ...report, fileReports: [] } : report,
    )
  }

  /** Whether a function runs because a trap handler names it: the line that seems to call it does not. */
  private isHandlerCall(
    { trapHandlers, command }: BashStopReport,
    name: string | undefined,
    line: OneBasedLine,
    path: string | undefined,
  ): boolean {
    const names = (text: string): boolean => namesFunction(text, name)
    const row =
      path === undefined ? undefined : this.sourceOf(path)?.rows[line - 1]
    if (row === undefined) return trapHandlers.some(names)
    // Bash hides an ERR handler from the function it calls, but the failing command stands on the calling line.
    return (
      !names(row) &&
      (trapHandlers.some(names) ||
        compareBashCommand(command, [row]) === 'same')
    )
  }

  /** Whether the command a line belongs to names the function it seems to call. Else Bash may have numbered other code by this line: that of an `eval`, of a trap handler, or of a `$( … )` of several lines. */
  private callsOn(
    path: string,
    line: OneBasedLine,
    name: string | undefined,
  ): boolean {
    const source = this.sourceOf(path)
    const own = source?.lines?.[line - 1]
    const firstLine = own?.kind === 'inside' ? own.firstLine : line
    const first = source?.lines?.[firstLine - 1]
    if (!source || first?.kind !== 'command') return false
    const rows = source.rows.slice(firstLine - 1, first.lastLine)
    return namesFunction(rows.join('\n'), name)
  }

  /** Whether a function stands around a line of the file: the definition nearest above the line is its own, and no trap handler defines another one of that name. */
  private standsIn(
    path: string,
    line: OneBasedLine,
    name: string | undefined,
    trapHandlers: readonly string[],
  ): boolean {
    const source = this.sourceOf(path)
    const above = source?.rows
      .slice(0, line)
      .filter((_, index) => source.lines?.[index]?.kind !== 'inside')
    const isOfHandler = trapHandlers.some((handler) =>
      handler.split(/[\n;]/).some((row) => functionDefinedOn(row) === name),
    )
    return (
      name !== undefined &&
      above?.map(functionDefinedOn).findLast(Boolean) === name &&
      !isOfHandler
    )
  }

  private placedOn(
    path: string,
    line: OneBasedLine,
  ): PlacedCommand | undefined {
    return this.editors.places.find(
      (placed) =>
        placed.path === path &&
        line >= placed.firstLine &&
        line <= placed.lastLine,
    )
  }

  /** Every breakpoint a line in an unproven file may be: in the files the name can mean, or, when no read of it was seen, in files of the same name. */
  private declinesOf(
    name: string,
    { doubt, paths }: Extract<BashFrameFile, { doubt: BashStopDoubt }>,
    line: OneBasedLine,
  ): BashDecline[] {
    const candidates =
      paths.length > 0
        ? paths
        : this.editors.places
            .map(({ path }) => path)
            .filter((path) => basename(path) === basename(name))
    return [...new Set(candidates)].flatMap((path) => {
      const placed = this.placedOn(path, line)
      if (!placed) return []
      const isOtherCode = placed.hasPaused && MAY_BE_ELSEWHERE.has(doubt)
      return isOtherCode ? [] : [{ path, line: placed.line, doubt }]
    })
  }

  /**
   * Whether the command is certainly the one the breakpoint pauses with: the first one that stands on its line, and that one each time after.
   */
  private isItsCommand(
    placed: PlacedCommand,
    path: string,
    report: BashStopReport,
    isInHandler: boolean,
  ): boolean {
    if (fitsTwoPlaces(report) || this.isFunctionEntry(path, report))
      return false
    if (placed.command === undefined && this.standsOn(placed, path, report))
      placed.command = report.command
    return (
      placed.command === report.command ||
      this.isInterrupted(path, report, isInHandler)
    )
  }

  /** Whether the command Bash names is only the one a signal came at, as newer versions name it all through the handler. The lines of a function that stands in the file are true all the same, unless an `eval` can have used their numbers. */
  private isInterrupted(
    path: string,
    report: BashStopReport,
    isInHandler: boolean,
  ): boolean {
    const [top] = report.frames
    return (
      isInHandler &&
      !report.hasEvaluated &&
      this.standsIn(path, report.line, top?.name, report.trapHandlers)
    )
  }

  /** Two spellings that cannot be compared are the same command only while Bash cannot have numbered other code by the lines of this file. */
  private standsOn(
    { firstLine, lastLine }: Pick<PlacedCommand, 'firstLine' | 'lastLine'>,
    path: string,
    report: BashStopReport,
  ): boolean {
    const rows = this.sourceOf(path)?.rows ?? []
    const compared = compareBashCommand(
      report.command,
      rows.slice(firstLine - 1, lastLine),
    )
    if (compared !== 'unknown') return compared === 'same'
    return !mayRepeatLines(report) && !standsInExitTrap(report)
  }
}
