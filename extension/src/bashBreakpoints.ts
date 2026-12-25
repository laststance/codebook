import { realpathSync } from 'node:fs'
import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  type BashFrameFile,
  BashSourceReads,
  type BashStopDoubt,
  readBashFile,
} from './bashSourceReads'
import type { BashFileReport, BashStopReport } from './pausedBashShell'
import { sha256 } from './runtimeSupport/utils/sha256'
import { compareBashCommand } from './utils/compareBashCommand'
import { describeBashLine } from './utils/describeBashLine'
import { shellKindOfPath } from './utils/isShellSource'
import { bashCommandName, readBashCommands } from './utils/readBashCommands'
import { type BashLine, scanBashLines } from './utils/scanBashLines'

/** One breakpoint as it stands in its file. */
type PlacedBreakpoint = {
  readonly id: number
  /** The line the editor shows: where the command begins. */
  readonly line: number
  /** Every line Bash may report the command on. */
  readonly firstLine: number
  readonly lastLine: number
  /** The first command the line paused with; the line's other commands do not pause. */
  command?: string
}

/** A Bash file with its lines read once. */
type BashSource = {
  readonly hash: string
  readonly rows: string[]
  /** `undefined` when the reading did not end clean and says nothing. */
  readonly lines: BashLine[] | undefined
}

/** A frame of a stop, with its file when it is known which text of which file ran. */
export type LocatedBashFrame = { name: string; path?: string; line: number }

/** A breakpoint a shell reached, its place, and the stack. */
export type BashHit = {
  breakpointId: number
  path: string
  line: number
  frames: LocatedBashFrame[]
}

/** A breakpoint that may have been reached: its command, or the text that ran, is not certain. */
export type BashDecline = {
  path: string
  line: number
  doubt: BashStopDoubt
}

/** Doubts that leave open whether the line ran at all. */
const MAY_BE_ELSEWHERE: ReadonlySet<BashStopDoubt> = new Set([
  'read-unseen',
  'which-file',
])

/** Whether a breakpoint only pauses: no condition, count or log message. */
function isPlainBreakpoint({
  condition,
  hitCondition,
  logMessage,
}: DebugProtocol.SourceBreakpoint): boolean {
  return !condition && !hitCondition && !logMessage
}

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

/** A row whose pipeline goes on below it, comment or not. */
const ENDS_IN_PIPE = /(?<!\|)\|&?\s*(?:#.*)?$/

/** The start of a function's definition, in either spelling. */
const FUNCTION_HEADER = /^\s*(?:function\s+([^\s()]+)|([^\s()=$'"]+)\s*\(\s*\))/

/** The name of the function whose definition a row begins. @example functionDefinedOn('say() {') // => 'say' */
function functionDefinedOn(row: string): string | undefined {
  const header = FUNCTION_HEADER.exec(row)
  return header?.[1] ?? header?.[2]
}

/** The words of a piece of Bash, without its comments. */
function wordsOf(text: string): string {
  const { commands } = readBashCommands(text)
  return commands
    .map(({ words }) => words.map((word) => word.text).join(' '))
    .join('\n')
}

/** Whether a text names a function; code in a sourced file runs as `source`, which is written `.` too. A script that unset `FUNCNAME` leaves no name to look for. */
function namesFunction(text: string, name: string | undefined): boolean {
  if (name === undefined) return false
  const words = wordsOf(text)
  return (
    words.split(/[^\w.:+-]+/).includes(name) ||
    (name === 'source' && /(?:^|[\s;&|({])\.\s/.test(words))
  )
}

/** Whether a row holds a command whose name is the value of a variable, so that it may call any function. */
function callsByValue(row: string): boolean {
  return readBashCommands(row).commands.some((command) =>
    bashCommandName(command)?.includes('$'),
  )
}

/** The name of the command Bash prints; those of its `$( … )` stand before it. */
function nameOfLast(printed: string): string | undefined {
  const command = readBashCommands(printed).commands.at(-1)
  return command && bashCommandName(command)
}

/** Whether the shell itself says that an `EXIT` or `ERR` trap runs. */
function isTrapSeen({ exitTrap, isInErrTrap }: BashStopReport): boolean {
  return exitTrap !== undefined || isInErrTrap
}

/** Whether the shell stands in the text of an `EXIT` or `ERR` trap itself, not in a function the trap called: Bash numbers that text by lines of the script on which other commands stand, and names the command before it. */
function isTrapText(report: BashStopReport, isInHandler: boolean): boolean {
  return isTrapSeen(report) && !isInHandler
}

/** Whether a trap handler can have called a function: one that the shell says runs, or one for a signal, of which it cannot say it. */
function mayBeCalledByTrap(report: BashStopReport): boolean {
  return report.exitTrap !== undefined || report.mayRunHandlers
}

/** The name the editor shows for a frame, 0 being the innermost; the outermost one is the script itself. */
function shownName(
  { frames }: Pick<BashStopReport, 'frames'>,
  index: number,
): string {
  const isScript = index === frames.length - 1
  return frames[index]?.name ?? (isScript ? 'main' : '(name not known)')
}

/** The real path of an existing file. */
function realPathOf(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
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
  private readonly placedByPath = new Map<string, PlacedBreakpoint[]>()
  private readonly sources = new Map<string, BashSource | undefined>()
  private readonly reads: BashSourceReads
  private lastId = 0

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
    for (const { firstLine, lastLine } of [
      ...this.placedByPath.values(),
    ].flat())
      for (let line = firstLine; line <= lastLine; line += 1) lines.add(line)
    return `|${[...lines].map((line) => `${line}|`).join('')}`
  }

  /** Replaces the breakpoints of one file and answers as `setBreakpoints` has to. */
  set(
    path: string,
    requested: readonly DebugProtocol.SourceBreakpoint[],
  ): DebugProtocol.Breakpoint[] {
    const realPath = realPathOf(path) ?? path
    const before = this.placedByPath.get(realPath) ?? []
    const placed: PlacedBreakpoint[] = []
    const answers = requested.map((breakpoint): DebugProtocol.Breakpoint => {
      const place = this.place(realPath, breakpoint)
      if (typeof place === 'string')
        return {
          id: (this.lastId += 1),
          verified: false,
          line: breakpoint.line,
          message: place,
        }
      const kept = before.find(({ line }) => line === place.line)
      const armed = kept ?? { id: (this.lastId += 1), ...place }
      placed.push(armed)
      return { id: armed.id, verified: true, line: armed.line }
    })
    this.placedByPath.set(realPath, placed)
    return answers
  }

  /** The place of a breakpoint, or why there is none. */
  private place(
    path: string,
    breakpoint: DebugProtocol.SourceBreakpoint,
  ): Omit<PlacedBreakpoint, 'id'> | string {
    const { line } = breakpoint
    if (!isPlainBreakpoint(breakpoint))
      return "Codebook's Bash debugger takes plain breakpoints only."
    // The editor hands every session all breakpoints of the workspace.
    if (shellKindOfPath(path) === 'no') return 'This is no Bash file.'
    const source = this.sourceOf(path)
    if (!source) return 'The file cannot be read.'
    if (!source.lines) return { line, firstLine: line, lastLine: line }
    const scanned = source.lines[line - 1]
    const refusal = describeBashLine(line, scanned)
    if (refusal || scanned?.kind !== 'command')
      return `Codebook cannot pause here: ${refusal ?? 'no command'}.`
    return { line, firstLine: line, lastLine: scanned.lastLine }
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
    if (this.isFunctionEntry(path, report)) return []
    if (
      isTrapText(report, isInHandler) ||
      !this.isItsCommand(placed, path, report, isInHandler)
    )
      return placed.command === undefined
        ? [{ path, line, doubt: 'other-command' }]
        : []
    return {
      breakpointId: placed.id,
      path,
      line,
      // A command of several lines is shown where it begins.
      frames: [{ name: shownName(report, 0), line, path }, ...frames],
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
      return [{ name: shownName(report, 0), line, path }, ...frames]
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
    if (!place || isTrapText(report, isInHandler)) return undefined
    const isCertain =
      this.standsOn(place, path, report) ||
      this.isInterrupted(path, report, isInHandler)
    return isCertain ? place.firstLine : undefined
  }

  /**
   * Says whether a subshell may have been started by the script's running `EXIT` trap although it does not know it: in Bash 4 and later a `( … )` forgets it. The text of the trap is numbered from line 1, where a script has its first line, never a command.
   * Called by {@link BashDebugServer} when it has to end the script.
   * @param report - What the subshell reported.
   * @param exitHandler - The script's `EXIT` trap.
   * @example breakpoints.mayBeInExitTrap(report, '( rm -r "$work" )') // => true, at a pause inside these brackets
   */
  mayBeInExitTrap(
    { frames, line, isScriptShell, exitTrap }: BashStopReport,
    exitHandler: string,
  ): boolean {
    const ofScript = frames.length > 1 ? (frames.at(-1)?.line ?? 0) : line
    return (
      !isScriptShell &&
      exitTrap === undefined &&
      exitHandler !== '' &&
      ofScript <= exitHandler.split('\n').length
    )
  }

  /**
   * Says whether the command about to run can stand behind the first one of a pipeline. Bash 3.2 reports it before it has started the whole pipeline.
   * Called by {@link BashDebugServer}, which then asks the shell for nothing that costs a process.
   * @param report - What the shell reported.
   * @returns `true` in doubt.
   * @example breakpoints.mayStandInPipe(report) // => true, at `sort` in `ls | sort`
   */
  mayStandInPipe(report: BashStopReport): boolean {
    const [top] = report.frames
    const file = top && this.fileOf(report, top)
    if (!file || 'doubt' in file) return true
    const text = this.pipelineAround(file.path, report.line)
    if (text === undefined) return true
    const written = readBashCommands(text)
    const name = nameOfLast(report.command)
    return (
      written.isBroken ||
      written.commands.some(
        (command) => command.isPiped && bashCommandName(command) === name,
      )
    )
  }

  /** The rows of the command a line belongs to, from the first one of its pipeline on. */
  private pipelineAround(path: string, line: number): string | undefined {
    const around = this.commandAround(path, line)
    if (!around) return undefined
    const rows = this.sourceOf(path)?.rows ?? []
    let begin = around.firstLine - 1
    while (begin > 0 && ENDS_IN_PIPE.test(rows[begin - 1] ?? '')) begin -= 1
    return rows.slice(begin, around.lastLine).join('\n')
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
    line: number,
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
    line: number,
  ): Pick<PlacedBreakpoint, 'firstLine' | 'lastLine'> | undefined {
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
      const { line } = caller
      const name = shownName(report, index + 1)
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
    line: number,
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

  /** Whether a trap handler called a function: a trap runs, or a handler names the function, and the line that seems to call it does not. */
  private isHandlerCall(
    report: BashStopReport,
    name: string | undefined,
    line: number,
    path: string | undefined,
  ): boolean {
    if (!mayBeCalledByTrap(report)) return false
    const names = (text: string): boolean => namesFunction(text, name)
    const isOfTrap =
      isTrapSeen(report) || [...report.traps.values()].some(names)
    const row =
      path === undefined ? undefined : this.sourceOf(path)?.rows[line - 1]
    return isOfTrap && (row === undefined || !(names(row) || callsByValue(row)))
  }

  /** Whether the command a line belongs to names the function it seems to call. Else Bash may have numbered other code by this line: that of an `eval`, of a trap handler, or of a `$( … )` of several lines. */
  private callsOn(
    path: string,
    line: number,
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
    { line, frames, traps }: BashStopReport,
  ): boolean {
    const name = frames[0]?.name
    const source = this.sourceOf(path)
    const above = source?.rows
      .slice(0, line)
      .filter((_, index) => source.lines?.[index]?.kind !== 'inside')
    const isOfHandler = [...traps.values()].some((handler) =>
      handler.split(/[\n;]/).some((row) => functionDefinedOn(row) === name),
    )
    return (
      name !== undefined &&
      above?.map(functionDefinedOn).findLast(Boolean) === name &&
      !isOfHandler
    )
  }

  private placedOn(path: string, line: number): PlacedBreakpoint | undefined {
    return this.placedByPath
      .get(path)
      ?.find(({ firstLine, lastLine }) => line >= firstLine && line <= lastLine)
  }

  /** Every breakpoint a line in an unproven file may be: in the files the name can mean, or, when no read of it was seen, in files of the same name. */
  private declinesOf(
    name: string,
    { doubt, paths }: Extract<BashFrameFile, { doubt: BashStopDoubt }>,
    line: number,
  ): BashDecline[] {
    const candidates =
      paths.length > 0
        ? paths
        : [...this.placedByPath.keys()].filter(
            (path) => basename(path) === basename(name),
          )
    return candidates.flatMap((path) => {
      const placed = this.placedOn(path, line)
      if (!placed) return []
      // A line that has paused is not lost because other code runs under its number later.
      const isOtherCode =
        placed.command !== undefined && MAY_BE_ELSEWHERE.has(doubt)
      return isOtherCode ? [] : [{ path, line: placed.line, doubt }]
    })
  }

  /**
   * Whether the command is certainly the one the breakpoint pauses with: the first one that stands on its line, and that one each time after.
   */
  private isItsCommand(
    placed: PlacedBreakpoint,
    path: string,
    report: BashStopReport,
    isInHandler: boolean,
  ): boolean {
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
    return isInHandler && !report.hasEvaluated && this.standsIn(path, report)
  }

  /** Two spellings that cannot be compared are the same command only while Bash cannot have numbered other code by the lines of this file. */
  private standsOn(
    { firstLine, lastLine }: Pick<PlacedBreakpoint, 'firstLine' | 'lastLine'>,
    path: string,
    report: BashStopReport,
  ): boolean {
    const rows = this.sourceOf(path)?.rows ?? []
    const compared = compareBashCommand(
      report.command,
      rows.slice(firstLine - 1, lastLine),
    )
    return (
      compared === 'same' || (compared === 'unknown' && !mayRepeatLines(report))
    )
  }
}
