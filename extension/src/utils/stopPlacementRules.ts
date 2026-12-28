import { resolve } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'
import type { z } from 'zod'

import type { CdpScriptId, OneBasedColumn, OneBasedLine } from '../domainTypes'
import type { Participant } from '../runtime'

import { boundColumnOfInstance } from './boundColumnOfInstance'
import {
  type BreakLocationsOnTheWay,
  type MappedBreakLocation,
  breakLocationLinesOnTheWay,
} from './breakLocationLinesOnTheWay'
import type {
  pausedServerBindingSchema,
  PreparedStop,
  RegistrationStatus,
  RouteHandlerStop,
  ServerStopPlace,
  StopInstance,
  StopModule,
} from './configuredBrowserRunHelpers'
import { sourceLineOf } from './configuredBrowserRunHelpers'
import { isAnnouncedScriptOf } from './isAnnouncedScriptOf'
import { isFrameAtPosition } from './isFrameAtPosition'
import type { GeneratedPosition } from './isGeneratedPositionBefore'
import { isModuleInAnotherLayer } from './isModuleInAnotherLayer'
import { isPauseInScript } from './isPauseInScript'
import { isSameGeneratedPosition } from './isSameGeneratedPosition'
import { nextModuleAddressesOf } from './nextModuleAddressesOf'
import {
  isNodeApiHit,
  isViteServerHit,
  webpackProfileOf,
} from './routeHandlerProfile'
import { sameScriptUrl } from './sameScriptUrl'
import type { LibraryStopLayer } from './sealLibraryStop'
import {
  effectiveSfcCitationEndLine,
  isStopLineBlankOrComment,
} from './sfcStopPlacement'

/**
 * Finds the break locations the debugger passed on its way to a binding, for {@link rebuildRuleFromBreakLocations}: from the first generated position the sealed map puts on the line the stop was requested on, to the generated place of the binding ({@link breakLocationLinesOnTheWay}).
 * @param stop - The stop whose binding is judged.
 * @param bound - The line and column the debugger bound the stop at.
 * @param places - The module's break locations mapped back to the source.
 * @param pausedThere - The generated place of the paused top frame on the bound line; `undefined` before any pause, when the first listed place from the requested one on that the map puts at `bound` is taken.
 * @param module - The script of the stop's module that paused: the sealed one, or an accepted instance for another layer, whose own map places the stop's requested line.
 * @returns The lines on the way with both generated places; `undefined` when the map names no generated position for the requested line, no listed place lies at the binding, or the binding lies before the requested place.
 * @example
 * ```ts
 * breakLocationsOnTheWayTo(stop, { line: 32, column: 11 }, places, undefined) // { lines: [], requestedAt: { lineNumber: 30, columnNumber: 1 }, boundAt: { lineNumber: 32, columnNumber: 52 } }
 * ```
 */
export function breakLocationsOnTheWayTo(
  stop: PreparedStop,
  bound: { line: OneBasedLine; column: OneBasedColumn },
  places: MappedBreakLocation[],
  pausedThere: GeneratedPosition | undefined,
  module: StopModule = stop,
): BreakLocationsOnTheWay | undefined {
  return breakLocationLinesOnTheWay(
    places,
    // The scan reads the map in generated order, so the first position it found for the line is the earliest, also when it stopped at its size limit. The paused script's own map gives it.
    module.verifier.generatedRangeOfLine(stop.armed.line).range?.start,
    bound,
    pausedThere,
  )
}

/**
 * Gives the place a stop's bound statement has in one script of its module, for the column check of {@link isPauseOfStop}: the stop's own binding for the sealed script, and for an accepted instance the column at which the instance's own map puts that statement ({@link boundColumnOfInstance}), because another layer's map can put the same statement at another column. The column is found once per binding.
 * @param stop - The declared stop.
 * @param module - The script the pause is in.
 * @returns The binding in that script's terms; `undefined` while the stop is not bound.
 * @example
 * ```ts
 * boundColumnIn(stop, moduleOf(stop, '1904')) // { line: 1, column: 4 } for a stop bound at 1:9 whose (middleware) instance maps that statement to column 4
 * ```
 */
export function boundColumnIn(
  stop: PreparedStop,
  module: StopModule,
): { line: OneBasedLine; column: OneBasedColumn } | undefined {
  const { bound } = stop
  if (!bound || module === stop) return bound
  // Any module but the stop itself is an accepted instance ({@link moduleOf}).
  const instance = module as StopInstance
  if (
    instance.boundColumn?.line !== bound.line ||
    instance.boundColumn.column !== bound.column
  )
    instance.boundColumn = {
      ...bound,
      instanceColumn: boundColumnOfInstance(
        stop.verifier,
        instance.verifier,
        bound,
      ),
    }
  return { line: bound.line, column: instance.boundColumn.instanceColumn }
}

/**
 * Says whether a server stop would be armed inside the statement its declared line begins, with no debugger to ask for a later place, as the first check of {@link confirmRequestedPlace}.
 * A stop whose declared line declares a binding it requires is requested after that whole statement ({@link requestAfterSelfDeclaringLine}). When the map was too large to scan completely and the partial scan found no position after the statement, the place chosen at preparation lies on the declared line, and only the debugger's break locations can move it. A browser stop's module is parsed when the stop is armed; a server module is often loaded only by the application input, and then nothing can be asked.
 * @param stop - The stop being armed for the first time.
 * @returns `true` for a server stop with a partial scan, a module that is not parsed yet, and a place before its earliest line ({@link PreparedStop.earliestRequestLine}); `false` otherwise, also for every browser stop and for a complete scan, whose place the scan already chose.
 * @example
 * ```ts
 * armsInsideDeclarationUnasked(stop) // true for a server stop on `export const mode = pick(` whose statement ends on line 3, partly scanned, before the server loaded the module
 * ```
 */
export function armsInsideDeclarationUnasked(stop: PreparedStop): boolean {
  return (
    stop.participant === 'server' &&
    !stop.scan.complete &&
    !stop.script &&
    stop.armed.line < stop.earliestRequestLine
  )
}

/**
 * Tells {@link registeredAfterRefusedNews} after each of its waits whether a stop's owned breakpoint still stands at the refused place that judgement began with; the adapter's later news can put the breakpoint at an accepted place, or at another refused one, while the run waits for the module or for the debugger's break locations.
 * @param stop - The declared server stop whose receipt is being read.
 * @param session - The stop's selected session.
 * @param place - The refused place the read of the receipt failed for.
 * @returns `true` while the breakpoint's refused place is that line and column; `false` once it stands at an accepted place (no refused place is left) or was refused at another place.
 * @example
 * ```ts
 * isStillRefusedAt(stop, session, { line: 4, column: 3 }) // false after news verified the breakpoint at 1:1, which the stop's rule accepts
 * ```
 */
export function isStillRefusedAt(
  stop: PreparedStop,
  session: vscode.DebugSession,
  place: { line: OneBasedLine; column: OneBasedColumn },
): boolean {
  const refusedNow = stop.breakpoint!.refusedPlace(session)
  return refusedNow?.line === place.line && refusedNow.column === place.column
}

/**
 * Says whether a binding read again names the column of a held pause on the stop's bound line, as the last check of {@link pauseAtMovedColumn} once that read has answered.
 * @param stop - A bound browser stop ({@link heldLocationOnBoundLine} gave the location); its bound line is read now, after the wait for the binding.
 * @param binding - The place the adapter's answer names ({@link completedPlace}); `undefined` when the binding could not be read, is not verified, or names no column the adapter reported either.
 * @param location - The generated location of the held pause's top frame.
 * @returns `true` when the binding is on the bound line at the pause's column; `false` when it could not be read, is on another line, or did not move to that column.
 * @example
 * ```ts
 * isBoundAtHeldColumn(stop, undefined, location) // false
 * ```
 */
export function isBoundAtHeldColumn(
  stop: PreparedStop,
  binding: { line: OneBasedLine; column: OneBasedColumn } | undefined,
  location: Protocol.Debugger.Location,
): boolean {
  return (
    binding?.line === stop.bound!.line &&
    binding.column === stop.verifier.originalColumn(location)
  )
}

/**
 * Says whether the map's rule stands for a refused line without the debugger being asked, as the second check of {@link acceptsByBreakLocations}.
 * @param stop - The stop whose binding is judged.
 * @param line - The line the debugger bound the stop on, which the stop's rule refuses.
 * @param citation - The stop's article excerpt.
 * @returns `true` for a line up to the requested one, for a line after the citation and for a module that is not parsed yet; `false` when the break locations can judge the line.
 * @example
 * ```ts
 * keepsMapRuleUnasked(stop, 96, { endLine: 95 }) // true: the line lies after the citation
 * ```
 */
export function keepsMapRuleUnasked(
  stop: PreparedStop,
  line: OneBasedLine,
  citation: { endLine: OneBasedLine },
): boolean {
  // Only a later line within the citation (and within the declared SFC script block) is refused for what lies between it and the requested line, and only a parsed module can be asked.
  return (
    line <= stop.armed.line ||
    line > effectiveSfcCitationEndLine(citation.endLine, stop.sfcRegion) ||
    !stop.script
  )
}

/**
 * Says whether a stop keeps the place its scan chose without the debugger being asked, as the second check of {@link confirmRequestedPlace}.
 * @param stop - The stop being armed for the first time.
 * @returns `true` for a complete scan, for a partial one that found the line the stop is requested on when that line is not before its earliest line ({@link PreparedStop.earliestRequestLine}): they already chose the place, and for a module that is not parsed yet (the debugger cannot be asked); `false` when the break locations must decide.
 * @example
 * ```ts
 * keepsPlaceUnasked(stop) // true for a stop whose map was scanned completely
 * ```
 */
export function keepsPlaceUnasked(stop: PreparedStop): boolean {
  // A complete scan, and a partial one that found the requested line from the stop's earliest line on, already chose the place.
  return (
    stop.scan.complete ||
    (stop.armed.line >= stop.earliestRequestLine &&
      stop.scan.positions.some(
        (position) => position.line === stop.armed.line,
      )) ||
    !stop.script
  )
}

/**
 * Says whether a stop's kept judgement may be applied to a pause in a script, as a check of {@link acceptsAsJudged} and {@link isRefusalJudged}: a coexisting instance's generated code can differ from the sealed script's and from every other instance's, so a judgement taken in one of them is never reused for another.
 * @param stop - The stop whose binding is judged.
 * @param module - The script of the stop's module that paused.
 * @returns `true` when the stop has no kept judgement, or it was taken in this script; for any script that is no coexisting instance, a judgement taken in no coexisting instance (today's rule).
 * @example
 * ```ts
 * isJudgedInScript(stop, moduleOf(stop, '5036')) // false while the kept judgement was taken in the coexisting instance '3794'
 * ```
 */
export function isJudgedInScript(
  stop: PreparedStop,
  module: StopModule,
): boolean {
  const judged = stop.judgedBinding
  return (
    !judged ||
    judged.scriptId ===
      (module.coexisting ? module.script?.scriptId : undefined)
  )
}

/**
 * Tells {@link ownedBindingPlace} whether a verified binding is the acknowledged breakpoint in the stop's cited file.
 * @param stop - The paused server stop.
 * @param binding - The binding's id and, when the adapter names it, its file.
 * @param breakpointId - The adapter's id of the acknowledged registration.
 * @returns `false` for another id and for a binding the adapter reports in another file; `true` otherwise, also when it names no file.
 * @example
 * ```ts
 * isAcknowledgedInSource(stop, { id: 0, source: { path: '/foreign/source.ts' } }, 0) // false
 * ```
 */
export function isAcknowledgedInSource(
  stop: PreparedStop,
  binding: z.infer<typeof pausedServerBindingSchema>,
  breakpointId: number,
): boolean {
  if (binding.id !== breakpointId) return false
  const path = binding.source?.path
  // A binding the adapter reports in another file is not the cited source's.
  return !path || resolve(path) === stop.bundle.sourcePath
}

/**
 * Tells {@link bindBoundPlace} whether an earlier stop is another declaration of the same participant and file: one on another line, whose bound place must not be this stop's too.
 * @param candidate - An earlier declared stop.
 * @param stop - The declared stop whose binding was accepted by its rule.
 * @returns `true` for a stop of the same participant in the same original file that is declared on another line; `false` for one declared on the same line (a statement that runs twice).
 * @example
 * ```ts
 * isDeclaredElsewhereInFile(this.stops[0], this.stops[1]) // true for src/theme.ts:1 and src/theme.ts:3
 * ```
 */
export function isDeclaredElsewhereInFile(
  candidate: PreparedStop,
  stop: PreparedStop,
): boolean {
  return (
    candidate.participant === stop.participant &&
    candidate.bundle.sourcePath === stop.bundle.sourcePath &&
    candidate.source.line !== stop.source.line
  )
}

/**
 * Reads the sealed source text for a line after a declared stop's line that could hold code, for {@link canLaterLineBind} when the stop's map was too large to scan completely.
 * @param stop - The declared stop whose own line has no position.
 * @param endLine - The last line of the stop's citation.
 * @returns `true` when a line after the declared one, up to `endLine`, is neither blank nor a comment; `false` when the declared line is the citation's last or every later line is blank or comment-only.
 * @example
 * ```ts
 * hasLaterCodeLine(stop, 95) // false for a stop declared above nothing but comments
 * ```
 */
function hasLaterCodeLine(stop: PreparedStop, endLine: OneBasedLine): boolean {
  const limit = effectiveSfcCitationEndLine(endLine, stop.sfcRegion)
  for (let line = stop.source.line + 1; line <= limit; line++)
    if (!isStopLineBlankOrComment(stop, line)) return true
  return false
}

/**
 * Names the break location a second request would have taken on a requested line that can pause, for the journal entry of {@link journalSlidePastPausableLine}.
 * @param pausableColumns - The break locations of the requested line, ascending and not empty.
 * @param requestedColumn - The column the stop was requested at.
 * @returns The nearest break location before the requested column, otherwise the line's first.
 * @example
 * ```ts
 * nearestPausableColumn([3, 20], 2) // 3
 * ```
 */
export function nearestPausableColumn(
  pausableColumns: number[],
  requestedColumn: number,
): number | undefined {
  return (
    pausableColumns.findLast(
      (pausableColumn) => pausableColumn < requestedColumn,
    ) ?? pausableColumns[0]
  )
}

/**
 * Says whether the debugger named at least one break location on a line, for {@link rearmOnRequestedLine} and {@link journalSlidePastPausableLine} right after they asked {@link pausableColumns}.
 * @param columns - What the debugger answered for the line; `undefined` when the adapter cannot list break locations.
 * @returns `true` for a line that can pause; `false` for a line that cannot, and when the adapter cannot say.
 * @example
 * ```ts
 * hasPausableColumn([]) // false
 * ```
 */
export function hasPausableColumn(
  columns: number[] | undefined,
): columns is number[] {
  return Boolean(columns?.length)
}

/**
 * Tells {@link bindBoundPlace} whether a stop's verified binding is the given place.
 * @param candidate - A declared stop; one that is not bound yet is at no place.
 * @param place - The verified binding to compare with.
 * @returns `true` when the stop is bound at that line and column.
 * @example
 * ```ts
 * isBoundAt(stop, { line: 23, column: 5 }) // false before the stop is armed
 * ```
 */
export function isBoundAt(
  candidate: PreparedStop,
  place: { line: OneBasedLine; column: OneBasedColumn },
): boolean {
  return (
    candidate.bound?.line === place.line &&
    candidate.bound.column === place.column
  )
}

/** Gives a place only when it lies after a line, for the two checks of a server acknowledgement against the line its stop was requested on ({@link acknowledgedOnRequestedLine}, {@link secondServerAcknowledgement}). @example placeAfterLine({ line: 23, column: 5 }, 22) // { line: 23, column: 5 } */
export function placeAfterLine(
  place: { line: OneBasedLine; column: OneBasedColumn } | undefined,
  line: OneBasedLine,
): { line: OneBasedLine; column: OneBasedColumn } | undefined {
  return place && place.line > line ? place : undefined
}

/** Names the place a stop's breakpoint was requested at when that is not the declared position (the first mapped position after an unmapped declared line, or a second request on its line), for the deadline texts of a server stop, whose breakpoint waits there. @example requestedElsewhere(stop) // 'requested at 39:9', or undefined for a stop requested where it was declared */
export function requestedElsewhere(stop: PreparedStop): string | undefined {
  const { armed, source } = stop
  return armed.line === source.line && armed.column === source.column
    ? undefined
    : `requested at ${armed.line}:${armed.column}`
}

/**
 * Says whether a registration read means that the adapter holds no acknowledged breakpoint for a server stop, for the two deadline texts ({@link notHitServerFirstStopReason}, {@link unboundServerNextStopReason}) before they append {@link unacknowledgedText}.
 * @param status - The status {@link registrationStatus} read.
 * @returns `true` for `refused` (refused, revoked or moved to a refused place) and for `unknown` (no current receipt); `false` for `pending` and `bound`.
 * @example
 * ```ts
 * isUnacknowledged('pending') // false
 * ```
 */
export function isUnacknowledged(
  status: RegistrationStatus['status'],
): boolean {
  return status === 'refused' || status === 'unknown'
}

/**
 * Names where a stop's breakpoint is requested, for the text of a binding that never verifies ({@link verifiedBrowserBinding}), so an agent sees the place the debugger was asked for and how Codebook chose it.
 * @param stop - The stop whose binding did not verify.
 * @returns
 * - `requested column C` for a stop requested where it was declared
 * - `requested at L:C, the first mapped position after the declared line` for a declared line without a mapped position ({@link resolveArmedPlace})
 * - `requested at L:C, the first place the debugger can pause at after the declared line` when the map was too large to scan and the break locations chose the place ({@link confirmRequestedPlace})
 * - `requested again at L:c, the line's break location before the first requested column C` after a second request ({@link rearmOnRequestedLine})
 * @example
 * ```ts
 * requestedAt(stop) // 'requested column 9'
 * ```
 */
export function requestedAt(stop: PreparedStop): string {
  const { armed, source, firstRequest } = stop
  // A second request names the column it replaced on its line.
  if (firstRequest)
    return `requested again at ${sourceLineOf(stop, armed.line)}:${armed.column}, the line's break location before the first requested column ${firstRequest.column}`
  if (armed.line === source.line) return `requested column ${source.column}`
  // A map too large to scan left the place to the debugger's break locations.
  const chosenBy = stop.scan.complete
    ? 'the first mapped position after the declared line'
    : 'the first place the debugger can pause at after the declared line'
  return `requested at ${sourceLineOf(stop, armed.line)}:${armed.column}, ${chosenBy}`
}

/** Names a moved place for the two deadline texts. @example boundAt({ line: 23, column: 5 }) // '(bound at 23:5)' */
export function boundAt(place: {
  line: OneBasedLine
  column: OneBasedColumn
}): string {
  return `(bound at ${place.line}:${place.column})`
}

/** Says whether a line the debugger bound a browser stop on is refused by the stop's rule and no second request can help, for each look of {@link verifiedBrowserBinding}: a refused line up to the requested one (a line before the declared line). @example isRefusedBeforeRequest(stop, 21) // true for a stop declared and requested on line 22 */
export function isRefusedBeforeRequest(
  stop: PreparedStop,
  line: OneBasedLine,
): boolean {
  return !stop.acceptsBoundLine(line) && line <= stop.armed.line
}

/** Gives {@link isRefusalJudged} the judgement a stop's rule was last built for when it was this binding's line and column. @example judgementOf(stop, { line: 7, column: 3 }) // { line: 7, column: 3, generated: { lineNumber: 6, columnNumber: 2 } } */
function judgementOf(
  stop: PreparedStop,
  bound: { line: OneBasedLine; column: OneBasedColumn },
): PreparedStop['judgedBinding'] {
  const judged = stop.judgedBinding
  return judged?.line === bound.line && judged.column === bound.column
    ? judged
    : undefined
}

/** Tells {@link bindParsedScript} whether a stop's module was already announced under another script id than the one announced now. @example isSealedAsAnotherScript(stop, event) // false for the module's first announcement */
export function isSealedAsAnotherScript(
  stop: PreparedStop,
  event: Protocol.Debugger.ScriptParsedEvent,
): boolean {
  return stop.script !== undefined && stop.script.scriptId !== event.scriptId
}

/** Tells whether a script id names the sealed script of a stop's module or an accepted instance of it for another webpack layer. @example isScriptOfModule(stop, '1904') // true for the accepted (middleware) instance */
export function isScriptOfModule(
  stop: PreparedStop,
  scriptId: CdpScriptId,
): boolean {
  return scriptId === stop.script?.scriptId || stop.instances.has(scriptId)
}

/**
 * Turns the receipt a registration read returned into what {@link registrationStatus} reports.
 * @param receipt - The adapter's current receipt; `undefined` while a newer registration request is unanswered.
 * @returns The receipt's `pending` or `bound`, or `unknown` without a receipt.
 * @example
 * ```ts
 * receiptStatus(undefined) // { status: 'unknown' }
 * ```
 */
export function receiptStatus(
  receipt: { status: 'pending' | 'bound' } | undefined,
): RegistrationStatus {
  return receipt ? { status: receipt.status } : { status: 'unknown' }
}

/**
 * Tells whether a copy's top frame is at the place a stop is bound to, line and column: the run's binding, else the place its breakpoint verified, else the requested one.
 * Called by {@link isAtOwnedStopPosition}, so another statement of the same line is not taken for the owned stop.
 * @param session - The server session.
 * @param stop - The armed stop.
 * @param frame - The paused top frame.
 * @returns `true` when line and column both match.
 * @example isFrameAtOwnedPlace(session, stop, { line: 1, column: 10 }) // false for a stop bound at 1:1
 */
export function isFrameAtOwnedPlace(
  session: vscode.DebugSession,
  stop: PreparedStop,
  frame: { line: OneBasedLine; column: OneBasedColumn },
): boolean {
  const place =
    stop.bound ?? stop.breakpoint?.verifiedPlace(session) ?? stop.armed
  return frame.line === place.line && frame.column === place.column
}

/** Tells whether a pause's top frame is in the sealed script of a stop's module or in an accepted instance of it for another layer. @example isPauseInModuleOf(event, stop) // true for a pause in the (middleware) instance of the stop's file */
export function isPauseInModuleOf(
  event: Protocol.Debugger.PausedEvent,
  stop: PreparedStop,
): boolean {
  return (
    isPauseInScript(event, stop.script) ||
    [...stop.instances.values()].some((instance) =>
      isPauseInScript(event, instance.script),
    )
  )
}

/** Tells {@link unboundPauseInModule} whether a pause's top frame names the script id of a stop's module (the sealed script or an accepted instance for another layer), as far as either is known. @example hasTopFrameInScriptOf(event, stop) // false for a pause in another script */
export function hasTopFrameInScriptOf(
  event: Protocol.Debugger.PausedEvent,
  stop: PreparedStop,
): boolean {
  const scriptId = event.callFrames[0]?.location.scriptId
  return (
    scriptId === stop.script?.scriptId ||
    (scriptId !== undefined && stop.instances.has(scriptId))
  )
}

/** Tells {@link bindParsedScript} whether a script a server runtime announced is the module of a declared server stop loaded for another webpack layer than the sealed one. @example isModuleInAnotherLayerOfStop(stop, 'server', event) // true for (middleware)/./auth.config.ts while the stop was sealed as (action-browser)/./auth.config.ts */
export function isModuleInAnotherLayerOfStop(
  stop: PreparedStop,
  name: Participant,
  event: Protocol.Debugger.ScriptParsedEvent,
): boolean {
  return (
    stop.participant === 'server' &&
    name === 'server' &&
    Boolean(event.url) &&
    isModuleInAnotherLayer(stop.bundle.scriptUrl, event.url)
  )
}

/** Tells {@link bindParsedScript} whether a server stop's module announced again under a new script id is a coexisting instance and no change of the sealed module: a stop of a server participant, in an App Router run and, since a recompile or HMR of a page's server compile announces it again, in a Pages run too (browser stops keep failing on a re-announced module). @example isCoexistingModule(stop, 'server') // true for a server stop of an App Router run or a Pages run */
export function isCoexistingModule(
  stop: PreparedStop,
  name: Participant,
): boolean {
  return stop.participant === 'server' && name === 'server'
}

/**
 * Gives the script of a stop's module that a script id names, with its own bundle and map: the accepted instance for another layer when the id is one, the sealed module otherwise. Every comparison of a pause with a stop's generated code asks it, because the instances' generated code differs.
 * @param stop - The declared stop.
 * @param scriptId - The script a pause or location lies in; none gives the sealed module.
 * @returns The module that script is an instance of.
 * @example
 * ```ts
 * moduleOf(stop, '1904').verifier // the map of the (middleware) instance
 * ```
 */
export function moduleOf(
  stop: PreparedStop,
  scriptId?: CdpScriptId,
): StopModule {
  return (
    (scriptId === undefined ? undefined : stop.instances.get(scriptId)) ?? stop
  )
}

/**
 * Tells whether a paused script is the module of a route-handler stop: Next's webpack address for a route handler or a Pages API route, the `file://` URL of the real file together with the stop's own acknowledged breakpoint for an API server stop (D19).
 * Called by {@link armedRouteHandlerOf} for each armed stop.
 * @param session - The server session.
 * @param candidate - An armed stop.
 * @param scriptUrl - The address of the paused script.
 * @param hitIds - The breakpoint ids the adapter's `stopped` names.
 * @returns `true` when the script is the stop's module (and, for an API server stop, the pause names its breakpoint).
 * @example isScriptOfRouteHandlerStop(session, entry, 'file:///repo/apps/api/src/a.ts', [41])
 */
export function isScriptOfRouteHandlerStop(
  session: vscode.DebugSession,
  candidate: RouteHandlerStop,
  scriptUrl: string,
  hitIds: readonly number[],
): boolean {
  if (candidate.kind === 'node-api')
    return isNodeApiHit({
      realSourcePath: candidate.sourcePath,
      scriptUrl,
      acknowledgedId: candidate.breakpoint?.acknowledgedId(session),
      hitIds,
    })
  if (candidate.kind === 'vite-server')
    return isViteServerHit({
      realSourcePath: candidate.sourcePath,
      scriptUrl,
      acknowledgedId: candidate.breakpoint?.acknowledgedId(session),
      hitIds,
    })
  return nextModuleAddressesOf(
    webpackProfileOf(candidate.kind).layer,
    `./${candidate.packageRelative}`,
  ).some((address) => sameScriptUrl(address, scriptUrl))
}

/**
 * Translates a caller frame of a library stop's stack to the library source when the frozen maps cover it.
 * Called by the replay snapshot capture for every frame below the top one.
 * @param stop - The paused library stop.
 * @param frame - A DAP stack frame.
 * @returns The library source name, repository-relative path, line and column for a frame in the stop's built file at a uniquely mapped line; `undefined` otherwise (the frame keeps its built file, as the debugger reported it).
 * @example
 * translateLibraryFrame(stop, { id: 2, name: 'double', source: { path: builtAbsolutePath }, line: 9, column: 1 }) // => { name: 'core.ts', path: 'packages/lib/src/core.ts', line: 3, column: 1 }
 */
export function translateLibraryFrame(
  stop: PreparedStop,
  frame: DebugProtocol.StackFrame,
):
  | { name: string; path: string; line: OneBasedLine; column: OneBasedColumn }
  | undefined {
  const { library } = stop
  if (
    !library ||
    !frame.source?.path ||
    resolve(frame.source.path) !== stop.bundle.sourcePath
  )
    return undefined
  const place = library.frozen.toSource(
    library.builtPath,
    frame.line,
    undefined,
  )
  return place
    ? {
        name: library.frozen.stopPath.split('/').at(-1)!,
        path: library.frozen.stopPath,
        ...place,
      }
    : undefined
}

/**
 * Tells whether a script is a library stop's module in a webpack layer, in the build's spelling or in the resolved one the page's debugger announces ({@link isAnnouncedScriptOf}).
 * Called by {@link isBrowserLibraryCopy} for the server's copy of a browser library stop's module and by {@link isPageCopyOfStopModule} for the page's copy of a library stop's module.
 * @param stop - A declared stop; only a library stop has a library module.
 * @param layer - The layer of the copy asked about.
 * @param scriptUrl - The address the runtime announced for the script.
 * @returns `true` for a library stop whose module in that layer has the script's address; `false` for an app file's stop and every other script.
 * @example isLibraryModuleIn(stop, 'pages-dir-node', 'webpack-internal:///(pages-dir-node)/../../packages/lib/dist/esm/core.js') // true for a stop in packages/lib/src/core.ts
 */
export function isLibraryModuleIn(
  stop: ServerStopPlace,
  layer: LibraryStopLayer,
  scriptUrl: string,
): boolean {
  return (
    stop.library !== undefined &&
    nextModuleAddressesOf(layer, stop.library.runtimePath).some((address) =>
      isAnnouncedScriptOf(address, scriptUrl),
    )
  )
}

/**
 * Tells whether a line after a declared stop's line, within its citation, can carry a position, so a stop declared on a line without one is refused before any input only when there is no later place to request it at: the debugger verifies nothing on the declared line itself, and the stop is requested at the first mapped position after it ({@link resolveArmedPlace}), from which its rule is measured.
 * Called by the declared-line check of preparation. The sealed map decides when it was scanned completely; when it is too large to scan, the sealed source text decides, so a small and an oversized map follow one rule.
 * @param stop - The declared stop whose own line has no position.
 * @param endLine - The last line of the stop's citation; a binding after it is refused by the stop's rule anyway.
 * @returns
 * - `true` when the map has a position on a later line of the citation, or, for a map too large to scan, when a later line is neither blank nor a comment: arming then decides
 * - `false` when the declared line is the citation's last, or every later line has no position (blank or comment-only for a map too large to scan)
 * @example
 * ```ts
 * canLaterLineBind(stop, 95) // true for a stop declared on `return (` above `<form>`
 * ```
 */
export function canLaterLineBind(
  stop: PreparedStop,
  endLine: OneBasedLine,
): boolean {
  if (stop.scan.positions.some((position) => position.line > stop.source.line))
    return true
  if (stop.scan.complete) return false
  // The scan stopped at its size limit before it found a later position: any remaining line that could hold code may be where the stop is requested, which the debugger's break locations decide when it is armed.
  return hasLaterCodeLine(stop, endLine)
}

/**
 * Says whether a stop's rule holds for a pause on a bound line, as the second check of {@link acceptsAsJudged}.
 * @param stop - The stop whose binding is judged.
 * @param line - The line the debugger bound the stop on, which the rule accepts.
 * @param pausedThere - The generated place of the paused top frame on that line.
 * @returns `true` when the rule was not built for a generated place of this line (the map's rule, or a judgement of another line), and when it was built for exactly this place; `false` when it was built for another generated place of the line.
 * @example
 * ```ts
 * isRuleBuiltForPlace(stop, 32, { lineNumber: 32, columnNumber: 52 }) // true once the rule was built for the binding at generated 32:52
 * ```
 */
export function isRuleBuiltForPlace(
  stop: PreparedStop,
  line: OneBasedLine,
  pausedThere: GeneratedPosition,
): boolean {
  const judged = stop.judgedBinding
  // A rule that was not built for a generated place of this line holds wherever the program stands on it.
  if (judged?.line !== line || !judged.generated) return true
  return isSameGeneratedPosition(judged.generated, pausedThere)
}

/**
 * Says whether the stop's rule already refused this very binding at the generated place it is judged at, as the third check of {@link acceptsByBreakLocations} and of {@link acceptsUnderBreakLocations}: the refusal then stands, and the debugger is not asked and the journal not written a second time. The first judgement of a binding (when the adapter's news arrives, or the module is announced) keeps the journal entry, because that is when the run learned it; a later read of the receipt, before the input or at the pause, has nothing new to judge.
 * A pause at another generated place than the refusal was built for is new information and is judged once more, and so is a pause after a refusal that knew no generated place.
 * @param stop - The stop whose binding is judged.
 * @param bound - The line and column the debugger bound the stop at.
 * @param pausedThere - The generated place of the paused top frame on the bound line ({@link pausedOnLine}); `undefined` before any pause.
 * @returns `true` when the rule refuses the line and was built for this line and column, before a pause or for exactly the place of this pause; `false` otherwise.
 * @example
 * ```ts
 * isRefusalJudged(stop, { line: 7, column: 3 }, undefined) // true once the news that named 7:3 was judged and refused
 * ```
 */
export function isRefusalJudged(
  stop: PreparedStop,
  bound: { line: OneBasedLine; column: OneBasedColumn },
  pausedThere: GeneratedPosition | undefined,
  module: StopModule = stop,
): boolean {
  const judged = judgementOf(stop, bound)
  if (!judged || stop.acceptsBoundLine(bound.line)) return false
  // A refusal taken in another coexisting instance says nothing about this script's code.
  if (pausedThere && !isJudgedInScript(stop, module)) return false
  return !pausedThere || isSameGeneratedPosition(judged.generated, pausedThere)
}

/**
 * Names how a server stop's paused frame may take the place of its bound place, for {@link attributeFramePlace}, before the pause's breakpoint ids are read.
 * @param stop - The paused server stop, already bound.
 * @param frame - The debugger's top stack frame, if it reported one.
 * @param bound - Where the debugger reported the stop's breakpoint.
 * @returns
 * - `breakpoint.frame-column-attributed` with the frame's place, for a frame in the stop's file on the bound line at another column
 * - `breakpoint.frame-place-attributed` with the frame's place, for a frame in the stop's file on an earlier line that the stop's rule accepts ({@link PreparedStop.acceptsBoundLine}, which refuses every line before the declared one)
 * - `undefined` for no frame, a frame at the bound place or in another file, a line after the bound one, and a line the rule refuses
 * @example
 * frameAttributionOf(stop, frame, { line: 22, column: 24 }) // { entry: 'breakpoint.frame-place-attributed', place: { line: 18, column: 5 } } for a stop declared at 17:3
 */
export function frameAttributionOf(
  stop: PreparedStop,
  frame: DebugProtocol.StackFrame | undefined,
  bound: { line: OneBasedLine; column: OneBasedColumn },
):
  | {
      entry:
        | 'breakpoint.frame-column-attributed'
        | 'breakpoint.frame-place-attributed'
      place: { line: OneBasedLine; column: OneBasedColumn }
    }
  | undefined {
  // Kept apart: a failed predicate narrows `frame` to never.
  const place = frame && { line: frame.line, column: frame.column }
  // Compared at its own place, a frame can differ only by its file: one in another file is never attributed, and one at the bound place needs nothing.
  if (
    !place ||
    !isFrameAtPosition(frame, stop.bundle.sourcePath, place) ||
    isBoundAt(stop, place)
  )
    return undefined
  if (place.line === bound.line)
    return { entry: 'breakpoint.frame-column-attributed', place }
  // An earlier line is the stop's place only where its rule accepts it: the rule refuses every line before the declared one, which ran before the stop's statement.
  return place.line < bound.line && stop.acceptsBoundLine(place.line)
    ? { entry: 'breakpoint.frame-place-attributed', place }
    : undefined
}
