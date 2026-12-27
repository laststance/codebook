import type { DebugProtocol } from '@vscode/debugprotocol'

import type { StopIndex } from '../domainTypes'

import { type LldbGateStop, plainEntryPosition } from './lldbSessionGate'
import { mayBindOnLine } from './mayBindOnLine'

/** The first statement of the test's body, among the stops of the launch. */
export type LldbTestEntry = {
  /** Its index in the launch's stops; one past the declared ones when {@link isHidden}. */
  readonly stopIndex: StopIndex
  /** Whether it is there for the scope alone; `false` when the chat declared a stop on the same line, whose pause is shown. */
  readonly isHidden: boolean
}

/** One file's breakpoints: what the editor wants there now, and what `lldb-dap` last said about each place, under the id the editor knows. */
type FileTable = {
  source: DebugProtocol.Source
  entries: readonly DebugProtocol.SourceBreakpoint[]
  reports: Map<string, DebugProtocol.Breakpoint>
}

/** One `setBreakpoints` on its way: the places written, and the places its sender asked for. */
type TableWrite = {
  path: string
  written: readonly string[]
  asked: readonly DebugProtocol.SourceBreakpoint[]
}

/** Names a breakpoint's place in its file; `lldb-dap` holds one breakpoint for each. */
function placeOf({ line, column }: DebugProtocol.SourceBreakpoint): string {
  return `${line}:${column ?? ''}`
}

/** Names the place of a stop's breakpoint, which Codebook sets on the line without a column. */
function placeOfStop({ line }: LldbGateStop): string {
  return placeOf({ line })
}

/** Says whether a message is an event of this name. */
function isEventOf(
  message: DebugProtocol.ProtocolMessage,
  name: string,
): message is DebugProtocol.Event {
  return (
    message.type === 'event' && (message as DebugProtocol.Event).event === name
  )
}

/**
 * The one writer of the breakpoint tables of a launch's files. DAP replaces a file's whole table with each `setBreakpoints`, and two sides want something of it: the editor its breakpoints, Codebook the declared stops armed only while the test runs.
 *
 * Why it exists: with two writers one side's request undoes or delays the other's. Here every write is the editor's latest list, less the stops that are withdrawn, plus the test's first statement while it is awaited. So a change the learner makes goes out at once in every phase, and a withdrawn stop is never armed by it. The editor's answer names a withdrawn stop as it was last bound, and a breakpoint armed again keeps the id the editor knows.
 * Owned by {@link LldbTestScope}, which says when the stops are armed.
 *
 * @example
 * tables.areStopsArmed = false
 * tables.take(editorsRequest).arguments.breakpoints // the editor's list without the declared stops
 */
export class LldbBreakpointTables {
  /** Whether the declared stops are in the tables. */
  areStopsArmed = true
  /** Whether the program has not reached the test yet, so its first statement must be able to pause it. */
  isEntryAwaited = true
  private readonly tables = new Map<string, FileTable>()
  private readonly writes = new Map<number, TableWrite>()
  /** The id `lldb-dap` gave a breakpoint when it was armed again, and the id the editor knows it by. */
  private readonly knownIds = new Map<number, number>()
  private readonly stopOfId = new Map<number, number>()
  /** Stops whose breakpoint the editor took back: a later one on the line is the learner's. */
  private readonly releasedStops = new Set<number>()

  constructor(
    private readonly stops: readonly LldbGateStop[],
    private readonly entry: LldbTestEntry,
    private readonly hasLearnerBreakpoint: (stopIndex: StopIndex) => boolean,
  ) {}

  /** The files that have a table. */
  paths(): string[] {
    return [...this.tables.keys()]
  }

  /**
   * Takes a request of the editor: a `setBreakpoints` of a launch's file becomes the file's new wish and is written without the withdrawn stops.
   * Called by {@link LldbTestScope.admitRequest}.
   * @param request - The editor's request.
   * @returns The request to write now; any other request as it came.
   */
  take(request: DebugProtocol.Request): DebugProtocol.Request {
    if (request.command !== 'setBreakpoints') return request
    const args = request.arguments as DebugProtocol.SetBreakpointsArguments
    const { path } = args.source
    if (!path || !this.stops.some((stop) => stop.realPath === path))
      return request
    const entries = args.breakpoints ?? []
    for (const stop of this.stops)
      if (
        stop.realPath === path &&
        plainEntryPosition(entries, stop.line) === -1
      )
        this.releasedStops.add(stop.index)
    const places = new Set(entries.map(placeOf))
    const reports = [...(this.tables.get(path)?.reports ?? [])].filter(
      ([place]) => places.has(place),
    )
    this.tables.set(path, {
      source: args.source,
      entries,
      reports: new Map(reports),
    })
    return { ...request, arguments: this.write(path, request.seq, args) }
  }

  /**
   * Gives the arguments that write a file's table again, after {@link LldbBreakpointTables.areStopsArmed} or {@link LldbBreakpointTables.isEntryAwaited} changed.
   * Called by {@link LldbTestScope} for each of {@link LldbBreakpointTables.paths}.
   * @param path - The file.
   * @param seq - The number of the request that will carry them.
   * @returns The `setBreakpoints` arguments.
   */
  rewrite(
    path: string,
    seq: number,
  ): DebugProtocol.SetBreakpointsArguments | undefined {
    const table = this.tables.get(path)
    return (
      table &&
      this.write(path, seq, { source: table.source, sourceModified: false })
    )
  }

  /**
   * Gives a message of `lldb-dap` its breakpoints as the editor knows them, and keeps what it says about them.
   * Called by {@link LldbTestScope.receive} for each message, in the order they came.
   * @param message - The message as `lldb-dap` sent it.
   * @returns The message for the gate, the owner and the editor.
   */
  translate(
    message: DebugProtocol.ProtocolMessage,
  ): DebugProtocol.ProtocolMessage {
    if (message.type === 'response')
      return this.keepAnswer(message as DebugProtocol.Response)
    if (isEventOf(message, 'stopped')) return this.withKnownHits(message)
    return isEventOf(message, 'breakpoint')
      ? this.withKnownBreakpoint(message)
      : message
  }

  /** The launch's stop a breakpoint is, by the id the editor knows; `undefined` for the learner's. */
  stopOf(knownId: number): number | undefined {
    return this.stopOfId.get(knownId)
  }

  /** The line of a stop that shall be armed and is not bound there; `undefined` when each is. */
  unboundLine(): number | undefined {
    return this.stops.find((stop) => {
      const table = this.tables.get(stop.realPath)
      if (!table || !this.isOwn(stop) || this.isWithheld(stop)) return false
      const report = table.reports.get(placeOfStop(stop))
      return !report?.verified || !mayBindOnLine(stop, report.line, this.stops)
    })?.line
  }

  /** Whether the plain breakpoint on a stop's line is Codebook's: the editor did not take it back, or the test is still awaited there. */
  private isOwn({ index }: LldbGateStop): boolean {
    return (
      !this.releasedStops.has(index) ||
      (index === this.entry.stopIndex && this.isEntryAwaited)
    )
  }

  /** Whether the editor's breakpoint of a stop is left out of a write; one on whose line the learner has their own never is. */
  private isWithheld({ index }: LldbGateStop): boolean {
    if (this.hasLearnerBreakpoint(index)) return false
    return index === this.entry.stopIndex
      ? this.entry.isHidden && !this.isEntryAwaited
      : !this.areStopsArmed
  }

  /** Records and gives one write of a file's table. */
  private write(
    path: string,
    seq: number,
    args: DebugProtocol.SetBreakpointsArguments,
  ): DebugProtocol.SetBreakpointsArguments {
    const asked = this.tables.get(path)?.entries ?? []
    const withheld = new Set(
      this.stops
        .filter(
          (stop) =>
            stop.realPath === path &&
            !this.releasedStops.has(stop.index) &&
            this.isWithheld(stop),
        )
        .map((stop) => plainEntryPosition(asked, stop.line)),
    )
    const breakpoints = asked.filter((_, position) => !withheld.has(position))
    // The learner may take every breakpoint back; whether the test ran must still be known.
    const entry = this.stops.find(({ index }) => index === this.entry.stopIndex)
    if (
      this.isEntryAwaited &&
      entry?.realPath === path &&
      plainEntryPosition(breakpoints, entry.line) === -1
    )
      breakpoints.push({ line: entry.line })
    this.writes.set(seq, { path, written: breakpoints.map(placeOf), asked })
    return {
      ...args,
      breakpoints,
      ...(args.lines ? { lines: breakpoints.map(({ line }) => line) } : {}),
    }
  }

  /** Keeps the answer to a write, and gives it with one breakpoint for each its sender asked for. */
  private keepAnswer(response: DebugProtocol.Response): DebugProtocol.Response {
    const write = this.writes.get(response.request_seq)
    this.writes.delete(response.request_seq)
    const table = write && this.tables.get(write.path)
    if (!table || !response.success) return response
    const body = response.body as DebugProtocol.SetBreakpointsResponse['body']
    write.written.forEach((place, position) => {
      const report = body.breakpoints[position]
      if (report) this.keepReport(write.path, table, place, report)
    })
    const breakpoints = write.asked.map(
      (entry) =>
        table.reports.get(placeOf(entry)) ?? {
          verified: false,
          line: entry.line,
        },
    )
    return { ...response, body: { ...body, breakpoints } }
  }

  /** Keeps what `lldb-dap` says about one place, under the id the editor knows it by. */
  private keepReport(
    path: string,
    table: FileTable,
    place: string,
    report: DebugProtocol.Breakpoint,
  ): void {
    const stop = this.stops.find(
      (candidate) =>
        candidate.realPath === path &&
        placeOfStop(candidate) === place &&
        this.isOwn(candidate),
    )
    // The editor took the place back after this write: a breakpoint it sets there later is a new one.
    if (!stop && !table.entries.some((entry) => placeOf(entry) === place))
      return
    const known = table.reports.get(place)?.id ?? report.id
    if (report.id !== undefined && known !== undefined && report.id !== known)
      this.knownIds.set(report.id, known)
    table.reports.set(place, { ...report, id: known })
    if (stop && known !== undefined) this.stopOfId.set(known, stop.index)
  }

  private knownIdOf(id: number): number {
    return this.knownIds.get(id) ?? id
  }

  private withKnownHits(event: DebugProtocol.Event): DebugProtocol.Event {
    const body = event.body as DebugProtocol.StoppedEvent['body'] | undefined
    if (!body?.hitBreakpointIds) return event
    const hitBreakpointIds = body.hitBreakpointIds.map((id) =>
      this.knownIdOf(id),
    )
    return { ...event, body: { ...body, hitBreakpointIds } }
  }

  private withKnownBreakpoint(event: DebugProtocol.Event): DebugProtocol.Event {
    const body = event.body as DebugProtocol.BreakpointEvent['body'] | undefined
    if (body?.breakpoint?.id === undefined) return event
    const breakpoint = {
      ...body.breakpoint,
      id: this.knownIdOf(body.breakpoint.id),
    }
    for (const { reports } of this.tables.values())
      for (const [place, report] of reports)
        if (report.id === breakpoint.id)
          reports.set(place, { ...report, ...breakpoint })
    return { ...event, body: { ...body, breakpoint } }
  }
}
