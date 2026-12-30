import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'
import type { z } from 'zod'

import {
  ACTIVE_TIMEOUT_MS,
  MILLISECONDS_PER_SECOND,
  REPOSITORY_BINDING_HINT_EDGE_LINES,
  REPOSITORY_BINDING_HINT_NEAR_LINES,
} from '../constants'
import type { OneBasedColumn, OneBasedLine } from '../domainTypes'
import {
  OwnedBreakpointMovedError,
  OwnedBreakpointRemovedError,
  OwnedRepositoryBreakpoint,
  verifiedLineSchema,
} from '../ownedRepositoryBreakpoint'
import type { verifiedPlaceSchema } from '../ownedRepositoryBreakpoint'
import type { Participant } from '../runtime'
import { CAPTURE_TIMEOUT_MS } from '../runtimeSupport/constants'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type {
  BreakLocationsOnTheWay,
  MappedBreakLocation,
} from '../utils/breakLocationLinesOnTheWay'
import type { CompletedBindingPlace } from '../utils/completeBindingPlace'
import { completeBindingPlace } from '../utils/completeBindingPlace'
import type {
  ModuleStop,
  RegistrationStatus,
  ServerStopPlace,
  StopModule,
} from '../utils/configuredBrowserRunHelpers'
import {
  declaredLineOf,
  moduleStopsOf,
  requireModuleStop,
  sourceLineOf,
  sourceTermsOf,
} from '../utils/configuredBrowserRunHelpers'
import { configuredStopFields } from '../utils/configuredStopFields'
import { declarationStatementEndLine } from '../utils/declarationStatementEndLine'
import { declaredAndArmedPlace } from '../utils/declaredAndArmedPlace'
import type { GeneratedPosition } from '../utils/isGeneratedPositionBefore'
import { sameScriptUrl } from '../utils/sameScriptUrl'
import {
  createSfcScopedBindingRule,
  declarationScopeForStop,
  effectiveSfcCitationEndLine,
  isPositionAllowedForStop,
  requiredBindingsDeclaredOn,
} from '../utils/sfcStopPlacement'
import { StopNotPlacedError } from '../utils/stopNotPlacedError'
import {
  armsInsideDeclarationUnasked,
  boundAt,
  breakLocationsOnTheWayTo,
  hasPausableColumn,
  isBoundAt,
  isDeclaredElsewhereInFile,
  isJudgedInScript,
  isRefusalJudged,
  isRefusedBeforeRequest,
  isRuleBuiltForPlace,
  isScriptOfModule,
  isStillRefusedAt,
  isUnacknowledged,
  keepsMapRuleUnasked,
  keepsPlaceUnasked,
  moduleOf,
  nearestPausableColumn,
  placeAfterLine,
  receiptStatus,
  requestedAt,
  requestedElsewhere,
} from '../utils/stopPlacementRules'
import {
  isRenderStopAfterOperation,
  isStopOfOperation,
  stopNameOf,
  turnWordsOf,
} from '../utils/stopTurnRules'
import { thrownMessage } from '../utils/thrownMessage'

import type { StopBindingHost } from './stopBindingHost'

/**
 * Requests the breakpoint of each declared stop, judges where the debugger bound it, and words why a stop was not reached.
 *
 * {@link ConfiguredBrowserRun} arms its stops here; {@link PauseBinding} asks the same rules at a pause. It changes the stop it is handed, never a field of the run.
 *
 * @example
 * private readonly stopBinding = new StopBinding(createStopBindingHost(this))
 */
export class StopBinding {
  constructor(private readonly host: StopBindingHost) {}

  /**
   * Arms a stop before any input or resume can reach it, called by {@link ConfiguredBrowserRun.openPreparedRun} for the first stop and by {@link ConfiguredBrowserRun.armStopsAhead} for the others.
   * The breakpoint is requested at {@link ModuleStop.armed}: the declared position, or, because the debugger verifies nothing on a line without a mapped position, the first mapped position after such a declared line ({@link resolveArmedPlace}). The stop's rule is measured from that requested line. The requested column is a preference: a browser stop records the debugger's verified binding as its position, on the requested line or on a line the rule accepts, and a server stop's owned breakpoint is given the same rule for its acknowledgement.
   * For both participants, a binding acknowledged on a later line although the requested line can pause is answered with one more request, at that line's break location before the requested column ({@link rearmOnRequestedLine}), whether the stop's rule accepts that later line or refuses it; the stop is refused only when the second request is bound on a later line again, or no break location lies before the requested column. A later line the rule refuses is refused as such only when the requested line cannot pause, or the debugger cannot say.
   * @param stop - The declared stop.
   * @param beforeOperation - Whether the stop is armed before its operation is sent; a library stop whose module is not yet parsed is then refused ({@link ConfiguredBrowserRun.refuseLazyLibraryModule}).
   * @throws When a browser binding lands on a line the rule refuses or never verifies, a server registration is refused, a second request is bound past its line again, or a server stop's place lies inside the statement that declares a binding it requires and its module is not loaded yet ({@link confirmRequestedPlace}); each failure names the declared stop.
   * @example
   * ```ts
   * await this.armStop(this.host.stops[0]!)
   * ```
   */
  async armStop(stop: ModuleStop, beforeOperation = false): Promise<void> {
    const position = stop.source,
      participant = this.host.participants[stop.participant]
    if (!participant.selected || !participant.cdp)
      throw new Error('Declared debugger was not acquired')
    if (stop.participant === 'browser') {
      // The stops of an operation are armed before its input; one of versions 1 and 2, or one that could not be armed then, inside the continuation that precedes it.
      const phase =
        beforeOperation || stop === this.host.stops[0]
          ? 'before input'
          : 'while arming it inside the preceding continuation'
      this.host.refuseLazyLibraryModule(stop, beforeOperation)
      await this.host.untilModuleIsLoaded(stop, phase, beforeOperation)
      await this.host.assertExecutedModuleSealed(stop, phase)
    }
    // A map too large to scan left the place of a stop on a line it found no position for undecided; the parsed module's break locations decide it now.
    if (!stop.breakpoint) await this.confirmRequestedPlace(stop)
    let armed = stop.armed
    if (!stop.breakpoint && armed.line !== position.line)
      this.host.evidence.record('breakpoint.armed-after-declared-line', {
        participant: stop.participant,
        declared: { line: position.line, column: position.column },
        armed,
        ...stopNameOf(stop),
      })
    stop.breakpoint ??= this.requestBreakpoint(stop)
    if (stop.participant === 'server') {
      await this.acknowledgedOnRequestedLine(stop, armed)
      await this.host.verifySources()
      return
    }
    let binding = await this.verifiedBrowserBinding(stop)
    this.host.alive()
    // A binding on a later line of the statement the requested line begins is that statement's own break location: no second request, no slide.
    const insideStatement = this.acceptBindingInsideRequestedStatement(
      stop,
      binding,
    )
    // A line after the requested one is the stop's place only when the debugger could not pause on the requested line at all; when it can, the stop is requested once more at that line's break location before the requested column.
    if (
      !insideStatement &&
      binding.line > armed.line &&
      (await this.rearmOnRequestedLine(stop, binding))
    ) {
      const firstRequest = armed
      armed = stop.armed
      binding = await this.verifiedBrowserBinding(stop)
      this.host.alive()
      if (binding.line > armed.line)
        throw this.slideRefusal(stop, binding, firstRequest)
    }
    // No second request could be made (the requested line cannot pause, or the debugger cannot say): a later line the stop's rule refuses is refused now.
    if (!insideStatement) await this.assertBindingAccepted(stop, binding)
    this.bindBoundPlace(stop, binding)
    this.host.evidence.record('breakpoint.bound', {
      ...binding,
      requested: { line: position.line, column: position.column },
      ...declaredAndArmedPlace(position, armed),
      ...stopNameOf(stop),
    })
    await this.host.verifySources()
  }

  /**
   * Arms a browser stop of the entry load (`afterOperation: 0`) before the first navigation, without waiting for its module.
   * Why it exists: client code that runs while the entry page loads executes as soon as its module is parsed, so {@link armStop}'s wait for the module and its verified binding would arm the stop after the code ran. The breakpoint is requested and its registration awaited (a pending registration is accepted: the debugger binds it when the module's script is parsed, before it runs, because the browser launches with `pauseForSourceMap`); the module is sealed at parse ({@link ConfiguredBrowserRun.bindParsedScript}) and the binding is read at the pause ({@link ConfiguredBrowserRun.inspect}).
   * Called by {@link ConfiguredBrowserRun.loadEntryWithRenderStops} for each such stop, which then adds it to {@link ConfiguredBrowserRun.armedStops}.
   * @param stop - A browser stop with `afterOperation: 0`.
   * @throws The registration failure ({@link registrationFailure}) when the adapter refuses or revokes the registration; `Declared debugger was not acquired` without a browser session.
   * @example
   * ```ts
   * await this.armBrowserEntryStop(this.host.stops[1]!)
   * ```
   */
  async armBrowserEntryStop(stop: ModuleStop): Promise<void> {
    const participant = this.host.participants.browser
    if (!participant.selected || !participant.cdp)
      throw new Error('Declared debugger was not acquired')
    stop.breakpoint ??= this.requestBreakpoint(stop)
    const receipt = await this.registeredStop(stop)
    this.host.alive()
    this.host.evidence.record('breakpoint.registered', {
      participant: stop.participant,
      declaredIndex: stop.declaredIndex,
      ...receipt,
    })
    await this.host.verifySources()
  }

  /**
   * Refuses a browser stop's verified binding on a line the stop's rule does not accept, also by the debugger's own break locations ({@link acceptsByBreakLocations}), for {@link armStop} once no second request could move it back to the requested line.
   * @param stop - The browser stop being armed.
   * @param binding - The verified binding the stop would be bound at.
   * @throws The binding failure that names the declared stop, the place and the rule's reason ({@link refusedBindingText}), with the mapping hints.
   * @example
   * ```ts
   * await this.assertBindingAccepted(stop, { line: 26, column: 5 }) // throws 'Declared stop app/page.tsx:22 bound at 26:5, refused: line 23 between the declared line 22 and line 26 has a mapped position. …'
   * ```
   */
  private async assertBindingAccepted(
    stop: ModuleStop,
    binding: { line: OneBasedLine; column: OneBasedColumn },
  ): Promise<void> {
    const accepted = await this.acceptsByBreakLocations(stop, binding)
    this.host.alive()
    if (!accepted)
      throw this.bindingFailure(stop, this.refusedBindingText(stop, binding))
  }

  /**
   * Waits until the adapter acknowledged a server stop's registration while the stop is armed, for {@link armStop}; a pending registration is judged at its pause.
   * An acknowledgement on a later line, one the stop's rule accepts or one it refuses, is answered with one more request on the requested line when that line can pause ({@link rearmOnRequestedLine}).
   * @param stop - The server stop being armed; its owned breakpoint exists.
   * @param firstRequest - Where the stop was requested first ({@link ModuleStop.armed} before a second request).
   * @throws The registration's refusal when no second request could be made for it; the slide refusal ({@link slideRefusal}) when the second request was acknowledged on a later line again.
   * @example
   * ```ts
   * await this.acknowledgedOnRequestedLine(stop, stop.armed)
   * ```
   */
  private async acknowledgedOnRequestedLine(
    stop: ModuleStop,
    firstRequest: { line: OneBasedLine; column: OneBasedColumn },
  ): Promise<void> {
    let acknowledged = await this.serverAcknowledgement(stop)
    const laterPlace = placeAfterLine(acknowledged.place, firstRequest.line)
    if (laterPlace && (await this.rearmOnRequestedLine(stop, laterPlace)))
      acknowledged = await this.secondServerAcknowledgement(stop, firstRequest)
    if (acknowledged.refusal !== undefined)
      await this.requestRefusedAgain(stop, acknowledged)
  }

  /**
   * Decides a refused server registration for {@link acknowledgedOnRequestedLine}, once no second request on the requested line stands in its place: a reply the source map alone refused on a later line is requested again when the debugger's own break locations accept that line ({@link requestAgainUnderBreakLocations}).
   * @param stop - The server stop being armed.
   * @param refused - The refused acknowledgement ({@link serverAcknowledgement} with its `refusal`).
   * @returns Once the new request was acknowledged without a refusal.
   * @throws The registration's refusal when the break locations do not accept its place, and the new request's refusal when it was refused too.
   * @example
   * ```ts
   * if (acknowledged.refusal !== undefined) await this.requestRefusedAgain(stop, acknowledged)
   * ```
   */
  private async requestRefusedAgain(
    stop: ModuleStop,
    refused: Awaited<ReturnType<StopBinding['serverAcknowledgement']>>,
  ): Promise<void> {
    // A reply the source map alone refused on a later line is requested again when the debugger's own break locations accept that line.
    const acknowledged =
      refused.place && (await this.acceptsByBreakLocations(stop, refused.place))
        ? await this.requestAgainUnderBreakLocations(stop, refused.place)
        : refused
    // No second request could be made for a refused registration, or the second one was refused too: the refusal stands.
    if (acknowledged.refusal !== undefined) throw acknowledged.refusal
  }

  /**
   * Takes a stop's breakpoint back so that it can be requested once more; called by {@link requestAgainUnderBreakLocations} and {@link rearmOnRequestedLine}.
   * @param stop - The stop, whose breakpoint the debugger bound at a place its rule does not keep.
   * @throws When the debugger does not confirm the retirement.
   * @example await this.retireForNewRequest(stop)
   */
  private async retireForNewRequest(stop: ModuleStop): Promise<void> {
    // A page pause held for this stop's page answer is judged before the retirement forgets the breakpoint's ids.
    await this.host.judgeHeldBrowserStopsOf(stop)
    this.host.rememberServerCopyId(stop)
    await stop.breakpoint!.retire(
      this.host.participants[stop.participant].selected!,
      this.host.abort.signal,
    )
  }

  /**
   * Requests a server stop's breakpoint once more at the same place after its registration reply was refused on a later line that the debugger's own break locations accept ({@link acceptsByBreakLocations}), for {@link requestRefusedAgain}: a refused reply is never taken back, so the refused registration is retired, confirmed by the adapter, and the new one is judged by the stop's rebuilt rule.
   * @param stop - The server stop being armed; its rule was just rebuilt from the break locations.
   * @param place - Where the adapter verified the refused registration.
   * @returns The acknowledgement of the new request ({@link serverAcknowledgement}).
   * @throws When the refused registration's retirement is not confirmed, naming the stop and the place; a cancelled run keeps its own reason.
   * @example
   * ```ts
   * acknowledged = await this.requestAgainUnderBreakLocations(stop, { line: 32, column: 11 })
   * ```
   */
  private async requestAgainUnderBreakLocations(
    stop: ModuleStop,
    place: { line: OneBasedLine; column: OneBasedColumn },
  ): Promise<Awaited<ReturnType<StopBinding['serverAcknowledgement']>>> {
    try {
      await this.retireForNewRequest(stop)
    } catch (error) {
      if (this.host.abort.signal.aborted) throw error
      throw new Error(
        `Declared stop ${this.declaredAt(stop)} bound at ${place.line}:${place.column}, which the debugger's break locations accept, and its refused breakpoint could not be retired before a new request: ${thrownMessage(error)}`,
      )
    }
    this.host.alive()
    stop.breakpoint = this.requestBreakpoint(stop)
    this.host.evidence.record(
      'breakpoint.requested-again-after-break-locations',
      {
        participant: stop.participant,
        ...declaredAndArmedPlace(
          sourceTermsOf(stop).declared,
          sourceTermsOf(stop).armed,
        ),
        refusedPlace: { line: place.line, column: place.column },
      },
    )
    return this.serverAcknowledgement(stop)
  }

  /**
   * Reads the acknowledgement of a server stop's second request, for {@link acknowledgedOnRequestedLine} right after {@link rearmOnRequestedLine} made it.
   * @param stop - The server stop being armed, requested a second time.
   * @param firstRequest - Where the stop was requested first.
   * @returns The acknowledgement of the second request, on the requested line or before it.
   * @throws The slide refusal ({@link slideRefusal}) when the adapter acknowledged the second request on a later line again: the stop cannot be bound on the line it was requested on.
   * @example
   * ```ts
   * acknowledged = await this.secondServerAcknowledgement(stop, firstRequest)
   * ```
   */
  private async secondServerAcknowledgement(
    stop: ModuleStop,
    firstRequest: { line: OneBasedLine; column: OneBasedColumn },
  ): Promise<Awaited<ReturnType<StopBinding['serverAcknowledgement']>>> {
    const acknowledged = await this.serverAcknowledgement(stop)
    const laterPlace = placeAfterLine(acknowledged.place, firstRequest.line)
    if (laterPlace) throw this.slideRefusal(stop, laterPlace, firstRequest)
    return acknowledged
  }

  /**
   * Waits for the adapter's answer to a server stop's registration while the stop is armed and journals an acknowledged one as `breakpoint.registered`; called by {@link acknowledgedOnRequestedLine} for the first request and by {@link secondServerAcknowledgement} for the second.
   * A registration the adapter verified at a place the stop's rule refuses is returned with that place instead of thrown, so the caller can first ask whether the requested line can pause.
   * @param stop - The server stop being armed.
   * @returns
   * - `{ place }` for an acknowledged registration: where the adapter verified it on another line than requested (the receipt's `movedTo`), `undefined` on the requested line or while pending
   * - `{ place, refusal }` for a registration refused because of its place ({@link OwnedRepositoryBreakpoint.refusedPlace}): that place and the failure to throw when no second request is made
   * @throws The registration's failure when it was refused for another reason than its place, and for a cancelled run.
   * @example
   * ```ts
   * await this.serverAcknowledgement(stop) // { place: { line: 23, column: 5 } } for a stop requested at 22:40
   * ```
   */
  private async serverAcknowledgement(stop: ModuleStop): Promise<{
    place: { line: OneBasedLine; column: OneBasedColumn } | undefined
    refusal?: unknown
  }> {
    try {
      const receipt = await this.registeredStop(stop)
      this.host.alive()
      this.host.evidence.record('breakpoint.registered', {
        participant: stop.participant,
        // The stops of a set are armed together, so the entry names its own stop for the reader of the journal ({@link journaledBindingOfSnapshot}).
        declaredIndex: stop.declaredIndex,
        ...receipt,
      })
      return { place: receipt.movedTo }
    } catch (refusal) {
      const place = stop.breakpoint!.refusedPlace(
        this.host.participants[stop.participant].selected!,
      )
      // A cancelled run and a refusal that names no place keep their own failure.
      if (this.host.abort.signal.aborted || !place) throw refusal
      return { place, refusal }
    }
  }

  /**
   * Adds a stop's owned breakpoint to the editor at the place the stop is requested at ({@link ModuleStop.armed}), with the stop's line rule for its acknowledgement; {@link armStop} calls it for the first request and {@link rearmOnRequestedLine} for the second.
   * @param stop - The stop being armed.
   * @returns The owner of the new editor breakpoint; the adapter has not acknowledged it yet.
   * @example
   * ```ts
   * stop.breakpoint ??= this.requestBreakpoint(stop)
   * ```
   */
  private requestBreakpoint(stop: ModuleStop): OwnedRepositoryBreakpoint {
    return new OwnedRepositoryBreakpoint(
      stop.bundle.sourcePath,
      stop.armed.line,
      stop.armed.column,
      // The stop's rule is read at each acknowledgement, so a rule built again from the debugger's break locations ({@link acceptsByBreakLocations}) also judges the adapter's later news.
      (line) => stop.acceptsBoundLine(line),
    )
  }

  /**
   * Waits until the debugger verifies a browser stop's breakpoint, for {@link armStop}: once for the first request and once more after {@link rearmOnRequestedLine}.
   * @param stop - A browser stop whose owned breakpoint exists.
   * @returns The verified line and column: on a line the stop's rule accepts, or on a line after the requested one that the rule refuses, which {@link armStop} answers with a second request or refuses ({@link assertBindingAccepted}).
   * @throws When the binding lands before the declared line (at once, naming the condition) or never verifies within the bound (with the mapping hints); cancellation and an adapter failure keep their own reason.
   * @example
   * ```ts
   * const binding = await this.verifiedBrowserBinding(stop) // { verified: true, line: 23, column: 5 }
   * ```
   */
  private async verifiedBrowserBinding(
    stop: ModuleStop,
  ): Promise<z.infer<typeof verifiedPlaceSchema>> {
    const session = this.host.participants[stop.participant].selected!
    let boundElsewhere: z.infer<typeof verifiedPlaceSchema> | undefined,
      pollFailure: unknown
    try {
      return await waitUntil(
        async () => {
          let result: unknown
          try {
            result = await awaitResponse(
              session.getDebugProtocolBreakpoint(stop.breakpoint!.breakpoint),
              'repository binding',
              this.host.abort.signal,
            )
          } catch (error) {
            pollFailure = error
            throw error
          }
          const binding = this.verifiedBinding(stop, result)
          if (!binding) return undefined
          // The debugger chose a line the stop's rule refuses and no later poll moves it back, so the wait ends at once. A refused line after the requested one is returned: the requested line may still pause at an earlier column.
          if (isRefusedBeforeRequest(stop, binding.line)) {
            boundElsewhere = binding
            throw new Error('Repository breakpoint bound on another line')
          }
          return binding
        },
        `a verified binding of declared stop ${this.declaredAt(stop)} on its declared line or a later line its binding rule accepts (${requestedAt(stop)}); declare the stop on an executable statement the action reaches (${this.declaredField(stop)})`,
        ACTIVE_TIMEOUT_MS,
        this.host.abort.signal,
      )
    } catch (error) {
      throw this.bindingWaitFailure(stop, error, boundElsewhere, pollFailure)
    }
  }

  /**
   * Reads a browser stop's verified binding from what the editor answered while the stop is armed, for each look of {@link verifiedBrowserBinding}; a binding the editor answered without a column gets the adapter's ({@link completedPlace}).
   * @param stop - The browser stop being armed.
   * @param answered - What the editor answered for the stop's owned breakpoint.
   * @returns The verified line and column; `undefined` while the binding is unverified, absent, or names no column the adapter reported either.
   * @example
   * ```ts
   * this.verifiedBinding(stop, { id: 12, verified: true, line: 22 }) // { verified: true, line: 22, column: 3 } once the adapter's news named 22:3
   * ```
   */
  private verifiedBinding(
    stop: ModuleStop,
    answered: unknown,
  ): z.infer<typeof verifiedPlaceSchema> | undefined {
    const place = this.completedPlace(
      stop,
      verifiedLineSchema.safeParse(answered).data,
    )
    return place && { verified: true, line: place.line, column: place.column }
  }

  /**
   * Gives a verified binding the editor answered its whole place: a binding without a column, as both editors answer for a stop requested at column 1 once the adapter sent news about it, takes the column the adapter itself reported for that breakpoint, or, at a pause, the paused top frame's on that line ({@link completeBindingPlace}). Called wherever the run reads a binding from the editor: {@link verifiedBinding}, {@link PauseBinding.pauseAtMovedColumn}, {@link PauseBinding.serverBindingAtPause} and {@link PauseBinding.movedBrowserBinding}.
   * @param stop - The stop whose owned breakpoint was read.
   * @param binding - The verified binding's line and, when the editor kept it, its column; `undefined` for an answer that is no verified binding.
   * @param pausedAt - The generated place of the paused top frame, when the binding is read at the stop's pause; left out where no pause can vouch for a column.
   * @returns The binding's line and column with where the column came from; `undefined` for no verified binding, and for one without a column when neither the adapter nor the paused frame names one on its line.
   * @example
   * ```ts
   * this.completedPlace(stop, { line: 32 }) // { line: 32, column: 11, columnFrom: 'adapter' } for a breakpoint the adapter reported verified at 32:11
   * ```
   */
  completedPlace(
    stop: ModuleStop,
    binding: { line: OneBasedLine; column?: OneBasedColumn } | undefined,
    pausedAt?: Protocol.Debugger.Location,
  ): CompletedBindingPlace | undefined {
    if (!binding) return undefined
    const session = this.host.participants[stop.participant].selected!
    return completeBindingPlace(
      binding,
      stop.breakpoint!.reportedPlace(session),
      pausedAt && this.sourcePlaceOf(stop, pausedAt),
    )
  }

  /**
   * Maps a generated location of a stop's module back to its place in the sealed original, for {@link completedPlace} (the paused top frame) and {@link mappedBreakLocations} (each listed break location).
   * @param stop - The stop whose sealed map is asked.
   * @param location - A generated position in the stop's module.
   * @returns The one-based source line and column; `undefined` for unmapped generated code and for a place in another original.
   * @example
   * ```ts
   * this.sourcePlaceOf(stop, { lineNumber: 32, columnNumber: 52 }) // { line: 32, column: 11 }
   * ```
   */
  sourcePlaceOf(
    stop: ModuleStop,
    location: Pick<Protocol.Debugger.Location, 'lineNumber' | 'columnNumber'> &
      Partial<Pick<Protocol.Debugger.Location, 'scriptId'>>,
  ): { line: OneBasedLine; column: OneBasedColumn } | undefined {
    // A location in an instance of the module for another layer is mapped by that instance's own map.
    const { verifier } = moduleOf(stop, location.scriptId),
      line = verifier.originalLine(location),
      column = verifier.originalColumn(location)
    return line === undefined || column === undefined
      ? undefined
      : { line, column }
  }

  /**
   * Chooses what {@link verifiedBrowserBinding} throws when its wait ended without a verified binding on an accepted line, at the moment the wait ends.
   * @param stop - The browser stop whose binding was waited for.
   * @param error - What the wait threw.
   * @param boundElsewhere - The verified place on a line the stop's rule refuses, when a poll found one.
   * @param pollFailure - What a poll of the adapter threw, when one failed; `undefined` otherwise.
   * @returns
   * - The binding failure that names the refused place, for a binding on a refused line
   * - `error` itself, for a failed poll and for a cancelled run: they keep their own reason
   * - The binding failure with the wait's text and the mapping hints, for the expired wait
   * @example
   * ```ts
   * throw this.bindingWaitFailure(stop, error, undefined, undefined)
   * ```
   */
  private bindingWaitFailure(
    stop: ModuleStop,
    error: unknown,
    boundElsewhere: z.infer<typeof verifiedPlaceSchema> | undefined,
    pollFailure: unknown,
  ): unknown {
    if (boundElsewhere)
      return this.bindingFailure(
        stop,
        this.refusedBindingText(stop, boundElsewhere),
      )
    // Cancellation and an adapter failure keep their own reason; only the expired wait gains the mapping hints.
    if (pollFailure !== undefined || this.host.abort.signal.aborted)
      return error
    return this.bindingFailure(stop, thrownMessage(error))
  }

  /**
   * Requests a stop's breakpoint once more on the line it was requested on, when the debugger acknowledged it on a later line although that line can pause: the requested column lay after the line's last break location, so the break location before it is asked for instead of taking the later line as the stop. {@link armStop} calls it for both participants while the stop is armed, before any input or resume.
   * The first registration is retired, and its retirement confirmed by the adapter ({@link OwnedRepositoryBreakpoint.retire}), before the second replaces it: afterwards exactly one owned breakpoint exists, and none after a failure or a cancellation.
   * @param stop - The stop being armed; the adapter acknowledged its owned breakpoint.
   * @param binding - Where the debugger acknowledged the breakpoint, on a later line than requested.
   * @returns
   * - `true` when the stop was requested again: {@link ModuleStop.armed} names the new request and `stop.breakpoint` owns the new registration, whose acknowledgement the caller waits for
   * - `false` when the requested line cannot pause, the adapter cannot list break locations, or the stop's module is not parsed yet: the binding is left to the stop's line rule
   * @throws The slide refusal ({@link slideRefusal}) when the requested line can pause but has no break location before the requested column; and when the first registration's retirement is not confirmed.
   * @example
   * ```ts
   * if (await this.rearmOnRequestedLine(stop, { line: 23, column: 5 })) binding = await this.verifiedBrowserBinding(stop)
   * ```
   */
  private async rearmOnRequestedLine(
    stop: ModuleStop,
    binding: { line: OneBasedLine; column: OneBasedColumn },
  ): Promise<boolean> {
    // A server module the runtime has not announced has no break locations to ask for.
    if (!stop.script) return false
    const firstRequest = stop.armed,
      pausableColumns = await this.pausableColumns(stop, firstRequest.line)
    // An adapter that cannot list break locations, and a line that cannot pause, leave the binding to the line rule.
    if (!hasPausableColumn(pausableColumns)) return false
    const column = this.secondRequestColumn(
      stop,
      binding,
      pausableColumns,
      firstRequest.column,
    )
    try {
      await this.retireForNewRequest(stop)
    } catch (error) {
      throw this.retirementFailure(
        stop,
        binding,
        firstRequest.line,
        column,
        error,
      )
    }
    this.host.alive()
    stop.armed = { line: firstRequest.line, column }
    stop.firstRequest = firstRequest
    stop.breakpoint = this.requestBreakpoint(stop)
    this.host.evidence.record('breakpoint.rearmed-on-requested-line', {
      participant: stop.participant,
      declared: { line: stop.source.line, column: stop.source.column },
      armed: stop.armed,
      firstRequest,
      firstBinding: { line: binding.line, column: binding.column },
      ...stopNameOf(stop),
    })
    return true
  }

  /**
   * Accepts a browser stop's verified binding that lies on a later line of the statement the requested line begins, for {@link armStop} before any second request.
   * The debugger binds a breakpoint requested on the first line of a statement that spans several lines at the statement's own break location, which can sit on a later line (`return f({` on line 32 binds inside the object on line 34). That place is the requested statement, so the stop's rule takes the lines of the statement as its own and the stop is journaled as `breakpoint.bound-inside-requested-statement`.
   * @param stop - The stop being armed; a library stop is not judged (its lines are built lines).
   * @param binding - Where the debugger bound the first request.
   * @returns `true` when the binding lies after the requested line and no later than the last line of the statement that begins on the requested line ({@link declarationStatementEndLine}); `false` when the text cannot tell where the statement ends, or the binding lies past it.
   * @example
   * ```ts
   * this.acceptBindingInsideRequestedStatement(stop, { line: 34, column: 44 }) // true for a stop requested on line 32 of a statement that ends on line 35
   * ```
   */
  private acceptBindingInsideRequestedStatement(
    stop: ModuleStop,
    binding: { line: OneBasedLine; column: OneBasedColumn },
  ): boolean {
    if (
      stop.library ||
      binding.line <= stop.armed.line ||
      !isPositionAllowedForStop(stop, binding.line, binding.column)
    )
      return false
    const scope = declarationScopeForStop(
      stop.sourceLines ?? stop.bundle.source.split(/\r\n|\r|\n/),
      this.host.definition.descriptor.anchors[stop.anchorIndex]!.endLine,
      stop.sfcRegion,
    )
    if (!scope) return false
    const statementEnd = declarationStatementEndLine(
      scope.lines,
      stop.armed.line,
      scope.endLine,
    )
    // A statement whose end the text cannot tell, and a binding past that end, stay with the slide rules.
    if (statementEnd === undefined || binding.line > statementEnd) return false
    const { acceptsBoundLine, bindingRefusal } = stop,
      requestedLine = stop.armed.line
    stop.acceptsBoundLine = (line) =>
      acceptsBoundLine(line) || (line > requestedLine && line <= statementEnd)
    stop.bindingRefusal = (line) =>
      line > requestedLine && line <= statementEnd
        ? undefined
        : bindingRefusal(line)
    this.host.evidence.record('breakpoint.bound-inside-requested-statement', {
      participant: stop.participant,
      declared: { line: stop.source.line, column: stop.source.column },
      armed: stop.armed,
      bound: { line: binding.line, column: binding.column },
      statementEndLine: statementEnd,
    })
    return true
  }

  /**
   * Chooses the column of a stop's second request on the line it was requested on, for {@link rearmOnRequestedLine}: the line's last break location before the first requested column.
   * @param stop - The stop being armed.
   * @param binding - Where the debugger acknowledged the first request, on a later line.
   * @param pausableColumns - The break locations of the requested line, ascending and not empty.
   * @param requestedColumn - The column of the first request.
   * @returns The column to request instead.
   * @throws The slide refusal ({@link slideRefusal}) when no break location lies before the requested column.
   * @example
   * ```ts
   * this.secondRequestColumn(stop, { line: 23, column: 5 }, [3, 20], 12) // 3
   * ```
   */
  private secondRequestColumn(
    stop: ModuleStop,
    binding: { line: OneBasedLine; column: OneBasedColumn },
    pausableColumns: number[],
    requestedColumn: number,
  ): number {
    const column = pausableColumns.findLast(
      (pausableColumn) => pausableColumn < requestedColumn,
    )
    if (column !== undefined) return column
    // A column before the line's first break location is told from one after its statement: the text names the break location the debugger bound on a later line.
    const firstBreak = pausableColumns[0]!
    throw this.slideRefusal(
      stop,
      binding,
      undefined,
      firstBreak > requestedColumn ? firstBreak : undefined,
    )
  }

  /**
   * Chooses what {@link rearmOnRequestedLine} throws when the first registration could not be retired before the second request.
   * @param stop - The stop being armed.
   * @param binding - Where the debugger acknowledged the first request.
   * @param requestedLine - The line of the first request, which can pause.
   * @param column - The column the second request would have taken on that line.
   * @param error - What the retirement threw.
   * @returns `error` itself for a cancelled run, otherwise the error that names the stop, the binding, the column and the retirement's reason.
   * @example
   * ```ts
   * throw this.retirementFailure(stop, { line: 23, column: 5 }, 22, 3, error)
   * ```
   */
  private retirementFailure(
    stop: ModuleStop,
    binding: { line: OneBasedLine; column: OneBasedColumn },
    requestedLine: number,
    column: OneBasedColumn,
    error: unknown,
  ): unknown {
    if (this.host.abort.signal.aborted) return error
    return new Error(
      `Declared stop ${this.declaredAt(stop)} bound at ${binding.line}:${binding.column} although line ${requestedLine} can pause at column ${column}, and its first breakpoint could not be retired before a second request there: ${thrownMessage(error)}`,
    )
  }

  /**
   * Waits for a declared stop's acknowledged registration, called wherever the run needs that receipt (arming, the final input check and the pause).
   * The tracker's refusal carries positions only as JSON, so the failure gains the declared stop and the mapping hints here; a breakpoint that was removed gets no hints, because another line would not help.
   * When the adapter's news moved the acknowledged breakpoint to a later line that the source map alone refuses (js-debug verifies a pending server breakpoint when its module loads), the debugger's own break locations judge that line once more ({@link acceptsByBreakLocations}); when they accept it, the owned breakpoint takes that place again ({@link OwnedRepositoryBreakpoint.retakeRefusedPlace}) and its receipt is read once more.
   * @param stop - A declared server stop whose owned breakpoint exists.
   * @param pausedAt - The generated place of the paused top frame, when the receipt is read at the stop's pause ({@link ConfiguredBrowserRun.inspect}): refused news is then judged up to that place.
   * @returns The adapter's current receipt, `pending` until the module loads and `bound` afterwards.
   * @throws When the adapter refuses or revokes the registration, for example by acknowledging a line the stop's binding rule refuses, also by the break locations.
   * @example
   * ```ts
   * const receipt = await this.registeredStop(stop) // { status: 'pending', ... }
   * ```
   */
  async registeredStop(
    stop: ModuleStop,
    pausedAt?: Protocol.Debugger.Location,
  ): Promise<Awaited<ReturnType<OwnedRepositoryBreakpoint['registered']>>> {
    const session = this.host.participants[stop.participant].selected!
    try {
      return await stop.breakpoint!.registered(session, this.host.abort.signal)
    } catch (error) {
      if (this.host.abort.signal.aborted) throw error
      // Only news that moved the breakpoint to a refused place is judged once more; every other failure stands.
      if (!(error instanceof OwnedBreakpointMovedError))
        throw this.registrationFailure(stop, error)
      return this.registeredAfterRefusedNews(stop, session, error, pausedAt)
    }
  }

  /**
   * Reads a server stop's receipt once more after the adapter's news moved its acknowledged breakpoint to a place the source map alone refuses, for {@link registeredStop} when its read failed for that reason.
   * @param stop - The declared server stop whose receipt was read.
   * @param session - The stop's selected session.
   * @param moved - The failure of the read, which carries the refused place.
   * @param pausedAt - The generated place of the paused top frame, when the receipt is read at the stop's pause.
   * @returns The receipt read again ({@link registeredStop}), once the debugger's own break locations accepted the place and the owned breakpoint took it again ({@link OwnedRepositoryBreakpoint.retakeRefusedPlace}), or once later news moved the breakpoint away from that place while this judgement waited ({@link isStillRefusedAt}).
   * @throws The registration failure ({@link registrationFailure}) when the breakpoint still stands at the refused place and the break locations refuse it too, or the module is not announced within the bound ({@link moduleAnnouncedForJudgement}) and the map's rule stands.
   * @example
   * ```ts
   * return this.registeredAfterRefusedNews(stop, session, error) // { status: 'bound', movedTo: { line: 32, column: 11 }, ... }
   * ```
   */
  private async registeredAfterRefusedNews(
    stop: ModuleStop,
    session: vscode.DebugSession,
    moved: OwnedBreakpointMovedError,
    pausedAt?: Protocol.Debugger.Location,
  ): ReturnType<StopBinding['registeredStop']> {
    // The adapter can report the breakpoint verified before the run's own channel announced the module, and the break locations cannot be asked without it.
    await this.moduleAnnouncedForJudgement(stop, moved.place.line)
    // The wait lasts up to the capture bound, and later news may have moved the breakpoint meanwhile: the receipt is read for the place it has now, and nothing is judged or refused for a place it left.
    if (!isStillRefusedAt(stop, session, moved.place))
      return this.registeredStop(stop, pausedAt)
    // The news named a place the map alone refused; the debugger's break locations may accept it, and then the breakpoint stands there (it may already, when {@link retakeNewsByBreakLocations} judged that news first), so the receipt is read once more.
    if (await this.acceptsByBreakLocations(stop, moved.place, pausedAt)) {
      stop.breakpoint!.retakeRefusedPlace(session)
      return this.registeredStop(stop, pausedAt)
    }
    // The debugger's answer took time too: the refusal stands only for the place the breakpoint still has.
    if (!isStillRefusedAt(stop, session, moved.place))
      return this.registeredStop(stop, pausedAt)
    throw this.registrationFailure(stop, moved)
  }

  /**
   * Waits a bounded time for a stop's module to be announced when only the debugger's break locations could lift the refusal of a line, for {@link registeredAfterRefusedNews}: the adapter's news about a pending breakpoint can be read before the run's own channel announces the module, and a receipt read in that window (before the input, or while a later stop is armed) would be refused by the source map alone, with a reason the judgement at the module's announcement lifts milliseconds later.
   * The wait ends with the module or after the capture bound; the map's reason is then given only when the module did not arrive.
   * @param stop - The stop whose receipt was read.
   * @param line - The line the adapter's news named, which the stop's rule refuses.
   * @example
   * ```ts
   * await this.moduleAnnouncedForJudgement(stop, 32) // returns at once for a parsed module, and for a line the break locations could not judge
   * ```
   */
  private async moduleAnnouncedForJudgement(
    stop: ModuleStop,
    line: OneBasedLine,
  ): Promise<void> {
    const citation = this.host.citationOf(stop)
    // A parsed module can be asked at once; a line before the requested one or after the citation (or SFC `<script>` block) is refused whatever the debugger lists.
    if (
      stop.script ||
      line <= stop.armed.line ||
      line > effectiveSfcCitationEndLine(citation.endLine, stop.sfcRegion)
    )
      return
    await waitUntil(
      () => stop.script,
      `the announcement of the module of declared stop ${this.declaredAt(stop)}`,
      CAPTURE_TIMEOUT_MS,
      this.host.abort.signal,
    ).catch(() => undefined)
    this.host.alive()
  }

  /**
   * Words a refused or lost registration for {@link registeredStop} and for the synchronous receipt check before input in {@link ConfiguredBrowserRun.dispatchInput}, so each place the run reads the receipt names the declared stop.
   * @param stop - The declared server stop whose registration failed.
   * @param error - What the tracker threw.
   * @returns The error to throw. A refusal names the next step (a new run, then another statement of the citation) and the configuration field of the stop, followed by the mapping hints; a removed breakpoint gets neither, because another line would not help, and one the run itself removed ({@link ConfiguredBrowserRun.givenUpBreakpoints}) says so. A breakpoint the adapter moved to a line the stop's rule refuses is worded as every refused binding ({@link refusedBindingText}): the place and the rule's reason.
   * @example
   * ```ts
   * throw this.registrationFailure(stop, error) // 'Declared stop app/actions.ts:36 was not registered: …. Start a new run; if the registration is refused again, declare this stop on another statement of its citation (configuration.source). Frozen source map positions …'
   * ```
   */
  registrationFailure(stop: ModuleStop, error: unknown): Error {
    // The adapter's later news put the acknowledged breakpoint on a line the stop's rule refuses.
    if (error instanceof OwnedBreakpointMovedError)
      return this.bindingFailure(
        stop,
        this.refusedBindingText(stop, error.place),
      )
    if (
      error instanceof OwnedBreakpointRemovedError &&
      stop.breakpoint &&
      this.host.givenUpBreakpoints.has(stop.breakpoint)
    )
      return new Error(
        `Declared stop ${this.declaredAt(stop)} was reached in the moment the run gave it up after its wait: its breakpoint was already being removed, so Codebook cannot show this pause. Start a new run only when the learner asks.`,
      )
    const reason = thrownMessage(error),
      message = `Declared stop ${this.declaredAt(stop)} was not registered: ${reason}`
    // A removed breakpoint is told by its type, not by its text.
    return error instanceof OwnedBreakpointRemovedError
      ? new Error(message)
      : this.bindingFailure(
          stop,
          `${message}. Start a new run; if the registration is refused again, declare this stop on another statement of its citation (${this.declaredField(stop)})`,
          // A run that goes on gives no advice to start again, and leaves the tracker's own record of the answer out.
          message.replace(/: \{.*\}$/s, ''),
        )
  }

  /** Names the configuration field that holds a declared stop's position, for the refusals that tell the agent what to change ({@link registrationFailure}, {@link slideRefusal}). @example this.declaredField(stop) // 'configuration.source' for the first stop */
  private declaredField(stop: ModuleStop): string {
    return configuredStopFields(
      this.host.definition.configuration.version,
      stop.declaredIndex,
    ).source
  }

  /** Names a declared stop by its file and line in the failures an agent reads, so it can tell which of its stops to change; stops that share one line (a line that runs twice) are told apart by their place in the declared order. @example this.declaredAt(stop) // 'app/actions.ts:36', or 'app/actions.ts:36 (stop 2 of 3)' when another stop names that line */
  declaredAt(stop: ServerStopPlace): string {
    const place = `${stop.source.path}:${declaredLineOf(stop)}`,
      sharesLine = this.host.stops.some(
        (other) =>
          other !== stop &&
          other.source.path === stop.source.path &&
          declaredLineOf(other) === declaredLineOf(stop),
      )
    return sharesLine
      ? `${place} (stop ${stop.declaredIndex + 1} of ${this.host.stops.length})`
      : place
  }

  /** Words a binding the stop's rule refuses, naming the condition that refused it, for {@link armStop} and {@link ConfiguredBrowserRun.inspect}. @example this.refusedBindingText(stop, { line: 3, column: 1 }) // 'Declared stop src/theme.ts:1 bound at 3:1, refused: line 2 between the declared line 1 and line 3 has a mapped position' */
  refusedBindingText(
    stop: ModuleStop,
    place: { line: OneBasedLine; column: OneBasedColumn },
  ): string {
    if (!isPositionAllowedForStop(stop, place.line, place.column))
      return `Declared stop ${this.declaredAt(stop)} bound at ${place.line}:${place.column}, refused: position ${place.line}:${place.column} lies outside the declared SFC ${stop.sfcRegion!.kind} block`
    return `Declared stop ${this.declaredAt(stop)} bound at ${place.line}:${place.column}, refused: ${stop.bindingRefusal(place.line) ?? 'the binding rule refused that line'}`
  }

  /**
   * Tells whether two stops would have their breakpoint at one place, which holds only one: the other one is then armed once this one was continued, as for a line that runs twice.
   * Called by {@link ConfiguredBrowserRun.waitsForPlace}. The editor sets each breakpoint in the page and in the server, so one line has one stop of the two sides at a time: a pause there could not be told to be the page's stop or the page's hit of the server's. Two columns of one line are two places only when the debugger can pause at both, and never with column 1, the whole line: the editor may write another column into that breakpoint as it opens the file, and only a breakpoint alone on its line is then still known.
   * @param stop - The stop to arm.
   * @param other - A stop that is armed.
   * @returns `false` for stops of two files or two lines, and for two later columns of one side with a break location each or in a module that the server has not loaded; `true` otherwise, also when the page's debugger does not say in time.
   * @example await this.sharesPlace(stop, other) // true for two stops at src/cart.ts:9:3
   */
  async sharesPlace(stop: ModuleStop, other: ModuleStop): Promise<boolean> {
    if (
      other.bundle.sourcePath !== stop.bundle.sourcePath ||
      other.armed.line !== stop.armed.line
    )
      return false
    if (other.participant !== stop.participant) return true
    const columns = [stop.armed.column, other.armed.column]
    if (columns[0] === columns[1] || columns.includes(1)) return true
    if (!stop.script) return stop.participant === 'browser'
    const pausable = await this.pausableColumns(
      stop,
      stop.armed.line,
      CAPTURE_TIMEOUT_MS,
    )
    this.host.alive()
    if (!pausable?.length) return true
    // The debugger takes the next break location from the requested column on, else the line's last one.
    const [place, otherPlace] = columns.map(
      (requested) =>
        pausable.find((column) => column >= requested) ?? pausable.at(-1),
    )
    return place === otherPlace
  }

  /**
   * Records where the debugger bound a stop, refusing a place that an earlier stop of the same participant and file, declared on another line, already bound: one statement would then be committed twice as two different stops, or the later stop would wait for a line that already ran. Declaring one line twice stays allowed (a statement that runs twice). Called by {@link armStop} and {@link ConfiguredBrowserRun.inspect} before anything is committed for the stop.
   * @param stop - The declared stop whose binding was accepted by its rule.
   * @param place - The verified binding.
   * @throws When an earlier declared stop has the same bound place; the text names both declared stops and the place.
   * @example
   * ```ts
   * this.bindBoundPlace(stop, { line: 23, column: 5 })
   * ```
   */
  bindBoundPlace(
    stop: ModuleStop,
    place: { line: OneBasedLine; column: OneBasedColumn },
  ): void {
    if (!isPositionAllowedForStop(stop, place.line, place.column))
      throw this.bindingFailure(
        stop,
        `Declared stop ${this.declaredAt(stop)} bound at ${place.line}:${place.column}, refused: position ${place.line}:${place.column} lies outside the declared SFC ${stop.sfcRegion!.kind} block`,
      )
    // {@link ConfiguredBrowserRun.takePlaceOfRun} reorders `this.host.stops`, so "earlier" is the declared order, not the array position.
    const earlier = moduleStopsOf(this.host.stops)
      .filter((candidate) => candidate.declaredIndex < stop.declaredIndex)
      .find(
        (candidate) =>
          isDeclaredElsewhereInFile(candidate, stop) &&
          isBoundAt(candidate, place),
      )
    if (earlier)
      throw this.bindingFailure(
        stop,
        `Declared stops ${this.declaredAt(earlier)} and ${this.declaredAt(stop)} both bound at ${place.line}:${place.column}; one bound place is one stop, so declare it once`,
      )
    // A library stop is accepted only where the built place maps back to its armed source line.
    this.host.assertLibraryPlace(stop, place)
    stop.bound = { line: place.line, column: place.column }
  }

  /**
   * Journals that a binding first known at a stop's pause lies past a requested line that can pause, called by {@link ConfiguredBrowserRun.inspect} for a server stop whose registration was still pending while it was armed and for a browser pause adopted after the debugger moved its breakpoint.
   * The program already stands on the bound line, so the binding stays accepted under the stop's line rule and nothing is refused; the entry `breakpoint.slid-past-pausable-line` lets the stop's `place` sentence name the column that pauses on the requested line ({@link journaledBindingOfSnapshot}, {@link describeBoundPlace}).
   * @param stop - The paused stop; its binding was accepted and recorded.
   * @param bound - Where the debugger has the breakpoint at the pause.
   * @example
   * ```ts
   * await this.journalSlidePastPausableLine(stop, { line: 36, column: 5 })
   * ```
   */
  async journalSlidePastPausableLine(
    stop: ModuleStop,
    bound: { line: OneBasedLine; column: OneBasedColumn },
  ): Promise<void> {
    if (bound.line <= stop.armed.line || !stop.script) return
    // The answer only words the stop's place, so it gets the short capture bound: an adapter that does not answer delays the stop's commit by that bound and no longer.
    const pausableColumns = await this.pausableColumns(
      stop,
      stop.armed.line,
      CAPTURE_TIMEOUT_MS,
    )
    // A requested line that cannot pause, or an adapter that cannot say or does not answer in time, leaves nothing to tell.
    if (!hasPausableColumn(pausableColumns)) return
    this.host.evidence.record('breakpoint.slid-past-pausable-line', {
      participant: stop.participant,
      ...declaredAndArmedPlace(
        sourceTermsOf(stop).declared,
        sourceTermsOf(stop).armed,
      ),
      bound: { line: bound.line, column: bound.column },
      pausableColumn: nearestPausableColumn(pausableColumns, stop.armed.column),
    })
  }

  /**
   * Builds the refusal of a stop the debugger bound on a later line although the line it was requested on can pause: the requested column lay after that line's last break location, so the later line is not the requested statement. {@link rearmOnRequestedLine} throws it when no break location lies before the requested column, and {@link armStop} when a second request there was bound on a later line again.
   * @param stop - The stop being armed.
   * @param binding - Where the debugger bound the breakpoint, on a later line than requested.
   * @param firstRequest - Where the stop was requested first, when it was then requested again at {@link ModuleStop.armed}; absent when no second request was made.
   * @param firstBreakColumn - The line's first break location when the requested column lay before it; the text then says so instead of "after its statement".
   * @returns The error to throw, with the mapping hints: it names the declared stop, the bound place, the line that can pause, the second request when there was one, and what to declare.
   * @example
   * ```ts
   * throw this.slideRefusal(stop, { line: 23, column: 5 })
   * ```
   */
  private slideRefusal(
    stop: ModuleStop,
    binding: { line: OneBasedLine; column: OneBasedColumn },
    firstRequest?: { line: OneBasedLine; column: OneBasedColumn },
    firstBreakColumn?: number,
  ): Error {
    const { armed, source } = stop,
      requestedColumn = (firstRequest ?? armed).column
    // A library stop's lines are built lines: the texts name the library source lines.
    const pausableLine =
        armed.line === source.line
          ? `the declared line ${declaredLineOf(stop)}`
          : `line ${sourceLineOf(stop, armed.line)}, where the stop was requested`,
      secondRequest = firstRequest
        ? `, and a second request at ${sourceLineOf(stop, armed.line)}:${armed.column} was bound on line ${sourceLineOf(stop, binding.line)} again`
        : ''
    const advice = this.slideAdvice(stop, firstBreakColumn)
    const reason =
      firstBreakColumn === undefined
        ? `so requested column ${requestedColumn} lies after its statement${secondRequest}`
        : `but requested column ${requestedColumn} lies before the line's first break location at column ${firstBreakColumn}, and the debugger bound that break location on a later line`
    return this.bindingFailure(
      stop,
      `Declared stop ${this.declaredAt(stop)} bound at ${sourceLineOf(stop, binding.line)}:${binding.column}, refused: the debugger can pause on ${pausableLine}, ${reason}; ${advice}`,
    )
  }

  /**
   * Words what to declare instead, as the last part of the refusal {@link slideRefusal} builds.
   * @param stop - The stop being armed.
   * @param firstBreakColumn - The line's first break location when the requested column lay before it.
   * @returns For a stop requested on its declared line, the column to declare; for a stop requested after it, the line and column to declare. Both name the configuration field.
   * @example
   * ```ts
   * this.slideAdvice(stop) // 'declare the column where the statement begins (configuration.source.column)'
   * ```
   */
  private slideAdvice(stop: ModuleStop, firstBreakColumn?: number): string {
    const { armed, source } = stop,
      field = this.declaredField(stop)
    // A requested column before the line's first break location is told to move onto it.
    if (firstBreakColumn !== undefined)
      return armed.line === source.line
        ? `declare column ${firstBreakColumn}, the line's first break location (${field}.column)`
        : `declare the stop on line ${armed.line} at column ${firstBreakColumn}, the line's first break location (${field})`
    // Codebook chose the column of a stop requested after its declared line, so the agent is told which line to declare.
    return armed.line === source.line
      ? `declare the column where the statement begins (${field}.column)`
      : `declare the stop on line ${armed.line} at the column where its statement begins (${field})`
  }

  /**
   * Asks the debugger where it can pause on one line of a stop's source, so a breakpoint the debugger moved to a later line because the line cannot pause is told from one requested after the line's last break location; {@link rearmOnRequestedLine} asks it for the line the stop was requested on.
   * The request covers only the generated range the sealed map gives for the line; a map too large to scan completely is asked for the whole module, because a partial scan may have missed mappings of the line. Every answered location is mapped back, since the range can hold places of other lines.
   * @param stop - The stop; its module is parsed (`stop.script` is set).
   * @param line - One-based line of the stop's source.
   * @param timeoutMs - How long the adapter's answer is waited for; left out while a stop is armed (the active bound), and the capture bound for {@link journalSlidePastPausableLine}, whose answer changes no decision.
   * @returns
   * - The one-based source columns of the line's break locations, ascending; empty when the debugger cannot pause on the line
   * - `undefined` when the adapter cannot list break locations, or did not answer within the bound
   * @example
   * ```ts
   * await this.pausableColumns(stop, 22) // [3] for a line whose statement begins at column 3
   * ```
   */
  private async pausableColumns(
    stop: ModuleStop,
    line: OneBasedLine,
    timeoutMs?: number,
  ): Promise<number[] | undefined> {
    const { range, complete } = stop.verifier.generatedRangeOfLine(line)
    // A completely scanned map without a position on the line leaves the debugger no place to pause there.
    if (complete && !range) return []
    const places = await this.mappedBreakLocations(
      stop,
      complete ? range : undefined,
      timeoutMs,
    )
    return places
      ?.filter((place) => place.line === line)
      .map((place) => place.column)
      .sort((left, right) => left - right)
  }

  /**
   * Asks the debugger for the break locations of a stop's module and maps each back to the sealed original, for {@link pausableColumns} (one line's generated range) and {@link confirmRequestedPlace} (the whole module, when its map was too large to scan).
   * @param stop - The stop; its module is parsed (`stop.script` is set).
   * @param range - The generated range to ask for, with an exclusive `end`; without it the whole module is asked.
   * @param timeoutMs - How long the adapter's answer is waited for; the request's own default (the active bound) when left out.
   * @param module - The script of the stop's module to ask: the sealed one, or an accepted instance for another layer (its locations are mapped by its own map).
   * @returns
   * - The one-based source place of every answered location the sealed map puts in the stop's original, with its zero-based generated position; a location in unmapped code or in another original is left out
   * - `undefined` when the adapter cannot list break locations, or did not answer within the bound
   * @example
   * ```ts
   * await this.mappedBreakLocations(stop) // [{ line: 22, column: 3, generated: { lineNumber: 21, columnNumber: 2 } }, { line: 23, column: 5, generated: { lineNumber: 22, columnNumber: 4 } }]
   * ```
   */
  private async mappedBreakLocations(
    stop: ModuleStop,
    range?: NonNullable<
      ReturnType<ModuleStop['verifier']['generatedRangeOfLine']>['range']
    >,
    timeoutMs?: number,
    module: StopModule = stop,
  ): Promise<MappedBreakLocation[] | undefined> {
    const scriptId = module.script!.scriptId
    let locations: Protocol.Debugger.BreakLocation[]
    try {
      ;({ locations } = await this.host.participants[
        stop.participant
      ].cdp!.request(
        'Debugger.getPossibleBreakpoints',
        range
          ? {
              start: { scriptId, ...range.start },
              end: { scriptId, ...range.end },
            }
          : { start: { scriptId, lineNumber: 0, columnNumber: 0 } },
        timeoutMs,
      ))
    } catch {
      this.host.alive()
      return undefined
    }
    this.host.alive()
    return locations.flatMap((location) => {
      const place = this.sourcePlaceOf(stop, location)
      if (!place || !isPositionAllowedForStop(stop, place.line, place.column))
        return []
      const { lineNumber, columnNumber = 0 } = location
      return [{ ...place, generated: { lineNumber, columnNumber } }]
    })
  }

  /**
   * Chooses the place of a stop whose sealed map was too large to scan completely and whose scan found no position on the line it is requested on, when {@link armStop} first arms it: a partial scan cannot say whether that line, or which later line, holds code, so the debugger's break locations decide.
   * The stop is requested at the first place the debugger can pause at from its earliest line ({@link ModuleStop.earliestRequestLine}) to the end of its citation: the declared line itself when it can pause there ("not found in a partial scan" is not "absent"), otherwise the first later line that can, and the stop's line rule is then measured from that line. A stop whose declared line declares a binding it requires is searched from the line after that whole declaration, so a break location inside a multi-line initializer or its callback, where the binding has no value yet, is never requested. A line that only looks like code in the text (the body of a block comment, a `>` that closes an opening tag) has no break location and is never requested.
   * The place chosen at preparation is kept when the debugger cannot be asked: the module is not parsed yet (a server stop before the input), the adapter cannot list break locations, or none lies in the citation. A server stop whose module is not parsed yet and whose place lies before its earliest line, inside the statement that declares a binding it requires, is refused instead ({@link armsInsideDeclarationUnasked}): it would pause where that binding has no value yet.
   * @param stop - The stop being armed for the first time.
   * @throws The binding failure that names the declared stop, the declaring statement and the line to declare the stop on ({@link insideUnloadedDeclarationText}), for such a server stop: before the input for the first stop, before the preceding stop is resumed for a later one.
   * @example
   * ```ts
   * await this.confirmRequestedPlace(stop) // stop.armed: { line: 39, column: 9 } for a blank declared line 38
   * ```
   */
  private async confirmRequestedPlace(stop: ModuleStop): Promise<void> {
    // No break locations can move this server stop past its declaring statement, so it is refused before it can pause inside it.
    if (armsInsideDeclarationUnasked(stop))
      throw this.bindingFailure(stop, this.insideUnloadedDeclarationText(stop))
    if (keepsPlaceUnasked(stop)) return
    const citation = this.host.citationOf(stop),
      first = (await this.mappedBreakLocations(stop))
        ?.filter(
          (place) =>
            place.line >= stop.earliestRequestLine &&
            place.line <= citation.endLine,
        )
        .sort(
          (left, right) => left.line - right.line || left.column - right.column,
        )[0]
    // The place chosen at preparation stands when it is the first place that can pause, or the debugger named none.
    if (!first || first.line === stop.armed.line) return
    stop.armed = { line: first.line, column: first.column }
    // The rule was built for a request on the line chosen at preparation; it is measured from the line the stop is requested on.
    const rule = createSfcScopedBindingRule(
      stop.source.line,
      citation,
      stop.scan,
      first.line,
      stop.sfcRegion,
    )
    stop.acceptsBoundLine = rule.accepts
    stop.bindingRefusal = rule.refusal
  }

  /**
   * Words the refusal of a server stop that {@link armsInsideDeclarationUnasked} finds, for {@link confirmRequestedPlace}: it names the bindings, the declaring statement and the first line the stop may be declared on, so the agent can move the stop past the statement.
   * @param stop - The server stop being armed; its declared line declares a binding it requires.
   * @returns The text without a trailing period, for {@link bindingFailure}; a one-line declaration is named by its line alone.
   * @example
   * ```ts
   * this.insideUnloadedDeclarationText(stop) // 'Declared stop src/mode.ts:1 requires mode, which line 1 declares in a statement that ends on line 3, so mode has no value before line 4; … Declare this stop on line 4 or a later line, within a citation that covers that line (configuration.source)'
   * ```
   */
  private insideUnloadedDeclarationText(stop: ModuleStop): string {
    const bindings = requiredBindingsDeclaredOn(
        stop,
        stop.sourceLines ?? stop.bundle.source.split(/\r\n|\r|\n/),
        stop.sfcRegion,
      ),
      names = bindings.join(' and '),
      declaredLine = declaredLineOf(stop),
      // A library stop's lines are built lines: the text names the library source lines.
      firstLine = sourceLineOf(stop, stop.earliestRequestLine),
      statementEnd = firstLine - 1
    // A statement that ends on its own line needs no second line number.
    const declaration =
      statementEnd === declaredLine
        ? `which line ${declaredLine} declares`
        : `which line ${declaredLine} declares in a statement that ends on line ${statementEnd}`
    return `Declared stop ${this.declaredAt(stop)} requires ${names}, ${declaration}, so ${names} ${bindings.length === 1 ? 'has' : 'have'} no value before line ${firstLine}; the sealed map was too large to scan completely and the server has not loaded the module yet, so Codebook cannot find where the debugger can pause from line ${firstLine} on. Declare this stop on line ${firstLine} or a later line, within a citation that covers that line (${this.declaredField(stop)})`
  }

  /**
   * Judges a binding the sealed map alone refuses once more from the debugger's own break locations, so a mapped line the debugger cannot pause on (a function head, its parameters, `try {`) does not lie between the requested and the bound line; {@link assertBindingAccepted}, {@link requestRefusedAgain}, {@link registeredAfterRefusedNews}, {@link retakeNewsByBreakLocations} and {@link PauseBinding.bindAtPause} call it before they refuse a binding.
   * A generated module does not keep the order of its source, so a break location lies between only when it lies, in the generated module, between the place the stop was requested at and the place of the binding ({@link breakLocationsOnTheWayTo}). When the debugger lists its break locations, the stop's rule is built again from them ({@link createBindingLineRule}) and kept for every later check of the stop, and `breakpoint.rule-from-break-locations` journals the lines that counted. The map's rule stands when the line lies before the requested one or after the citation, the module is not parsed yet, or the adapter cannot list break locations.
   * @param stop - The stop whose binding is judged.
   * @param bound - The line and column the debugger bound the stop at.
   * @param pausedAt - The generated place of the paused top frame, when the binding is judged at the stop's pause: on the bound line it is the binding's generated place. Without it the sealed map's place of the bound line and column is taken.
   * @returns `true` when the stop's rule, rebuilt from the break locations when they were read, accepts the line; `false` when it still refuses it.
   * @example
   * ```ts
   * await this.acceptsByBreakLocations(stop, { line: 32, column: 11 }) // true for a stop requested on line 26 whose lines 27 to 31 are mapped but have no break location between the two generated places
   * ```
   */
  async acceptsByBreakLocations(
    stop: ModuleStop,
    bound: { line: OneBasedLine; column: OneBasedColumn },
    pausedAt?: Protocol.Debugger.Location,
  ): Promise<boolean> {
    if (!isPositionAllowedForStop(stop, bound.line, bound.column)) return false
    const pausedThere = this.pausedOnLine(stop, bound.line, pausedAt)
    const module = moduleOf(stop, pausedAt?.scriptId)
    if (this.acceptsAsJudged(stop, bound.line, pausedThere, module)) return true
    const citation = this.host.citationOf(stop)
    if (
      keepsMapRuleUnasked(stop, bound.line, citation) ||
      isRefusalJudged(stop, bound, pausedThere, module)
    )
      return false
    // The break locations are read for the script that paused, and mapped and measured by its own map.
    const places = await this.mappedBreakLocations(
      stop,
      undefined,
      undefined,
      module,
    )
    return this.acceptsUnderBreakLocations(
      stop,
      bound,
      citation,
      places,
      pausedThere,
      module,
    )
  }

  /**
   * Gives the generated place of a paused top frame when it is the place of a binding on a line, for {@link acceptsByBreakLocations}: only a frame in the stop's module that the sealed map puts on the bound line says where that binding lies in the generated module.
   * @param stop - The stop whose binding is judged.
   * @param line - The line the debugger bound the stop on.
   * @param pausedAt - The generated place of the paused top frame; `undefined` when the binding is judged before any pause.
   * @returns The frame's generated position; `undefined` without a pause, for a frame in another script, and for one the map puts on another line.
   * @example
   * ```ts
   * this.pausedOnLine(stop, 32, { scriptId: '1922', lineNumber: 32, columnNumber: 52 }) // { lineNumber: 32, columnNumber: 52 }
   * ```
   */
  private pausedOnLine(
    stop: ModuleStop,
    line: OneBasedLine,
    pausedAt: Protocol.Debugger.Location | undefined,
  ): GeneratedPosition | undefined {
    if (!pausedAt || !this.isInModuleOnLine(stop, pausedAt, line))
      return undefined
    const { lineNumber, columnNumber = 0 } = pausedAt
    return { lineNumber, columnNumber }
  }

  /** Tells {@link pausedOnLine} whether a generated location lies in a stop's module (the sealed script or an accepted instance) and the map of that script puts it on a line. @example this.isInModuleOnLine(stop, { scriptId: '1922', lineNumber: 32, columnNumber: 52 }, 32) // true */
  private isInModuleOnLine(
    stop: ModuleStop,
    location: Protocol.Debugger.Location,
    line: OneBasedLine,
  ): boolean {
    // The pause is placed by the map of the script it is in: the sealed module or an accepted instance for another layer.
    return (
      isScriptOfModule(stop, location.scriptId) &&
      moduleOf(stop, location.scriptId).verifier.originalLine(location) === line
    )
  }

  /**
   * Says whether a stop's rule already accepts a bound line for the generated place it is judged at, as the first check of {@link acceptsByBreakLocations} and of {@link acceptsUnderBreakLocations}, so the debugger is asked only for a line the rule refuses, or for a pause the rule was not built for.
   * A rule rebuilt for this line before its pause took the binding's generated place from the sealed map ({@link ModuleStop.judgedBinding}); a pause at another generated place is judged once more, up to where the program really stands.
   * @param stop - The stop whose binding is judged.
   * @param line - The line the debugger bound the stop on.
   * @param pausedThere - The generated place of the paused top frame on that line ({@link pausedOnLine}); `undefined` before any pause.
   * @returns `false` for a line the rule refuses, and for a pause at another generated place than the rule was built for; `true` otherwise.
   * @example
   * ```ts
   * this.acceptsAsJudged(stop, 23, undefined) // true for a stop requested on line 22: the next line has nothing between
   * ```
   */
  private acceptsAsJudged(
    stop: ModuleStop,
    line: OneBasedLine,
    pausedThere: GeneratedPosition | undefined,
    module: StopModule = stop,
  ): boolean {
    if (!stop.acceptsBoundLine(line)) return false
    return (
      !pausedThere ||
      (isJudgedInScript(stop, module) &&
        isRuleBuiltForPlace(stop, line, pausedThere))
    )
  }

  /**
   * Judges a binding by the break locations the debugger listed, as the last step of {@link acceptsByBreakLocations}: the stop's rule is built again from them ({@link rebuildRuleFromBreakLocations}), kept on the stop and journaled as `breakpoint.rule-from-break-locations`.
   * For the judged binding only the break locations between the two generated places count ({@link breakLocationsOnTheWayTo}); when either generated place cannot be known, every line with a break location counts, as for every other line the kept rule is asked about later.
   * @param stop - The stop whose binding is judged.
   * @param bound - The line and column the debugger bound the stop at.
   * @param citation - The stop's article excerpt.
   * @param places - The module's break locations mapped back to the source ({@link mappedBreakLocations}); `undefined` when the adapter could not list them.
   * @param pausedThere - The generated place of the paused top frame on the bound line ({@link pausedOnLine}); `undefined` before any pause.
   * @param module - The script of the stop's module that paused: the sealed one, or an accepted instance for another layer, whose own map places the stop's requested line.
   * @returns What the stop's rule says without break locations (the rule in force stands) and when another judgement of the same stop already accepted the binding; otherwise what the rebuilt rule says.
   * @example
   * ```ts
   * this.acceptsUnderBreakLocations(stop, { line: 32, column: 11 }, citation, places, undefined) // true for a stop requested on line 26 when no listed place lies between the two generated places
   * ```
   */
  private acceptsUnderBreakLocations(
    stop: ModuleStop,
    bound: { line: OneBasedLine; column: OneBasedColumn },
    citation: { endLine: OneBasedLine },
    places: MappedBreakLocation[] | undefined,
    pausedThere: GeneratedPosition | undefined,
    module: StopModule = stop,
  ): boolean {
    if (!places) return stop.acceptsBoundLine(bound.line)
    // Another judgement of the same stop finished while the debugger answered: its rule stands, also when it refused this binding.
    if (this.acceptsAsJudged(stop, bound.line, pausedThere, module)) return true
    if (isRefusalJudged(stop, bound, pausedThere, module)) return false
    this.rebuildRuleFromBreakLocations(
      stop,
      bound,
      citation,
      places,
      pausedThere,
      module,
    )
    return stop.acceptsBoundLine(bound.line)
  }

  /**
   * Builds a stop's rule again for one binding from the break locations the debugger listed, keeps it on the stop with the generated place it was built for and journals it; the last step of {@link acceptsUnderBreakLocations}.
   * @param stop - The stop whose binding is judged.
   * @param bound - The line and column the debugger bound the stop at.
   * @param citation - The stop's article excerpt.
   * @param places - The module's break locations mapped back to the source.
   * @param pausedThere - The generated place of the paused top frame on the bound line; `undefined` before any pause.
   * @param module - The script of the stop's module that paused: the sealed one, or an accepted instance for another layer, whose own map places the stop's requested line.
   * @example
   * ```ts
   * this.rebuildRuleFromBreakLocations(stop, { line: 32, column: 11 }, citation, places, undefined) // stop.acceptsBoundLine(32) is then true when nothing lies between the two generated places
   * ```
   */
  private rebuildRuleFromBreakLocations(
    stop: ModuleStop,
    bound: { line: OneBasedLine; column: OneBasedColumn },
    citation: { endLine: OneBasedLine },
    places: MappedBreakLocation[],
    pausedThere: GeneratedPosition | undefined,
    module: StopModule = stop,
  ): void {
    const onTheWay = breakLocationsOnTheWayTo(
        stop,
        bound,
        places,
        pausedThere,
        module,
      ),
      breakLocationLines = [...new Set(places.map((place) => place.line))].sort(
        (left, right) => left - right,
      )
    const rule = createSfcScopedBindingRule(
      stop.source.line,
      citation,
      stop.scan,
      stop.armed.line,
      stop.sfcRegion,
      breakLocationLines,
      onTheWay && {
        line: bound.line,
        breakLocationLinesBetween: onTheWay.lines,
      },
    )
    stop.acceptsBoundLine = rule.accepts
    stop.bindingRefusal = rule.refusal
    stop.judgedBinding = {
      line: bound.line,
      column: bound.column,
      generated: onTheWay?.boundAt,
      ...(module.coexisting && { scriptId: module.script?.scriptId }),
    }
    this.journalRuleFromBreakLocations(
      stop,
      bound.line,
      citation,
      onTheWay ?? breakLocationLines,
    )
  }

  /**
   * Journals `breakpoint.rule-from-break-locations` for {@link rebuildRuleFromBreakLocations}: the lines of the citation after the requested one whose break location counted for the judged binding.
   * @param stop - The stop whose rule was rebuilt.
   * @param boundLine - The line the debugger bound the stop on.
   * @param citation - The stop's article excerpt.
   * @param counted - The break locations on the way to the binding, with both generated places, which the entry then names one-based; or, when the generated places were not known, every source line with a break location.
   * @example
   * ```ts
   * this.journalRuleFromBreakLocations(stop, 32, citation, { lines: [], requestedAt, boundAt }) // breakLocationLines: [32]
   * ```
   */
  private journalRuleFromBreakLocations(
    stop: ModuleStop,
    boundLine: OneBasedLine,
    citation: { endLine: OneBasedLine },
    counted: BreakLocationsOnTheWay | readonly number[],
  ): void {
    const oneBased = (place: GeneratedPosition) => ({
      line: place.lineNumber + 1,
      column: place.columnNumber + 1,
    })
    // On the way to a binding, the lines passed and the bound line itself count; without the generated places every line with a break location does.
    const lines = 'lines' in counted ? [...counted.lines, boundLine] : counted
    this.host.evidence.record('breakpoint.rule-from-break-locations', {
      participant: stop.participant,
      ...declaredAndArmedPlace(
        sourceTermsOf(stop).declared,
        sourceTermsOf(stop).armed,
      ),
      boundLine,
      breakLocationLines: [...new Set(lines)]
        .sort((left, right) => left - right)
        .filter(
          (candidate) =>
            candidate > stop.armed.line && candidate <= citation.endLine,
        ),
      ...('lines' in counted
        ? {
            generatedPlaces: {
              requested: oneBased(counted.requestedAt),
              bound: oneBased(counted.boundAt),
            },
          }
        : {}),
    })
  }

  /**
   * Judges the adapter's news about a stop's owned breakpoint once more by the debugger's own break locations when the source map alone refused the place it names, for {@link ConfiguredBrowserRun.onEvent} right after a `breakpoint` event changed that place and for {@link ConfiguredBrowserRun.judgeNewsRefusedBeforeModule} once the stop's module is announced: when they accept it, the breakpoint stands there ({@link OwnedRepositoryBreakpoint.retakeRefusedPlace}), so its verified place is what a pause is compared with, and a pause of the stop that was held meanwhile is taken at once ({@link ConfiguredBrowserRun.admitPauseHeldFor}).
   * @param stop - The declared stop whose owned breakpoint the news is about.
   * @param session - The session that sent the news.
   * @example
   * ```ts
   * this.host.track(this.retakeNewsByBreakLocations(stop, session))
   * ```
   */
  async retakeNewsByBreakLocations(
    stop: ModuleStop,
    session: vscode.DebugSession,
  ): Promise<void> {
    const place = stop.breakpoint?.refusedPlace(session)
    // News that restored an accepted place, or a refusal the break locations keep, leaves the registration as it is.
    if (!place || !(await this.acceptsByBreakLocations(stop, place))) return
    stop.breakpoint?.retakeRefusedPlace(session)
    // The stop may have paused while the debugger was asked: that pause was held because its line was still refused.
    this.host.admitPauseHeldFor(stop)
  }

  /**
   * Reads where the debugger put a stop's breakpoint when that is another line than declared, for a deadline text that must point the agent at the line that has to run; {@link unreachedFirstStopReason} and {@link unreachedNextStopReason} call it when their deadline expires.
   * A browser stop knows its binding from arming. A server stop knows it only at its pause, so before that the owned breakpoint's current acknowledgement is asked.
   * @param stop - The declared stop that was not reached.
   * @returns The bound line and column, or `undefined` when the stop is bound on the line it was declared on or its place is not known.
   * @example
   * ```ts
   * this.movedPlace(stop) // { line: 23, column: 5 } for a stop declared at 22:3
   * ```
   */
  movedPlace(
    stop: ModuleStop,
  ): { line: OneBasedLine; column: OneBasedColumn } | undefined {
    if (stop.bound)
      return stop.bound.line === stop.source.line ? undefined : stop.bound
    const session = this.host.participants[stop.participant].selected
    return session && stop.breakpoint?.movedTo(session)
  }

  /**
   * Words the failure of an action whose first declared stop never paused, read when that deadline expires (see {@link ConfiguredBrowserRun.action}).
   * The deadline starts when the action is accepted, before the input is sent; before the input was sent no stop or place explains anything. Afterwards the text names the declared stop: paused there without the debugger announcing it, or not hit, with the place a moved breakpoint is bound at (that line can lie in a branch the action skips) or, for a server stop, its registration and that the action's request may still be running.
   * @returns The bare text before the input, otherwise the text that names the declared stop and what is known about it.
   * @example
   * ```ts
   * this.unreachedFirstStopReason() // 'Repository input reached no verified pause'
   * ```
   */
  unreachedFirstStopReason(): string {
    const stop = requireModuleStop(this.host.stops[0]),
      opening = 'Repository input reached no verified pause'
    if (!this.host.operation?.inputDispatched) return opening
    const paused = this.unannouncedStopPlace(stop)
    if (paused)
      return `${opening}: declared stop ${this.declaredAt(stop)} is paused at ${paused}, but the debugger did not announce that stop within ${ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s of the accepted action`
    return this.notHitFirstStopReason(stop, opening)
  }

  /**
   * Words the failure of an action whose first declared stop was not hit after the input was sent; the second half of {@link unreachedFirstStopReason}, reached when no pause of that stop is held.
   * @param stop - The first declared stop.
   * @param opening - The text every form of the failure begins with.
   * @returns The opening alone while the page stands paused at a server stop's breakpoint under the run's own resume: the deadline's text names that pause next ({@link ConfiguredBrowserRun.withPagePauseUnderResume}), and it, not a line that did not run, is why no stop followed. Otherwise the text that names the stop and, in this order, the place a moved breakpoint is bound at, a server stop's registration ({@link notHitServerFirstStopReason}), or that its line must execute.
   * @example
   * ```ts
   * this.notHitFirstStopReason(stop, 'Repository input reached no verified pause') // '…: declared stop app/components/sign-in-form.tsx:74 was not hit within 20 s of the accepted action; its line must execute after the input'
   * ```
   */
  notHitFirstStopReason(stop: ModuleStop, opening: string): string {
    // The page stands paused under the run's own resume: no line of a declared stop is to blame.
    if (this.host.openPageResume()) return opening
    const moved = this.movedPlace(stop),
      notHit = `was not hit within ${ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s of the accepted action`
    if (moved)
      return `${opening}: declared stop ${this.declaredAt(stop)} ${boundAt(moved)} ${notHit}; the bound line, not the declared one, must execute after the input`
    if (stop.participant === 'server')
      return this.notHitServerFirstStopReason(stop, opening, notHit)
    return `${opening}: declared stop ${this.declaredAt(stop)} ${notHit}; its line must execute after the input`
  }

  /**
   * Words the failure of an action whose first declared stop is a server stop that was not hit and whose breakpoint did not move; called by {@link notHitFirstStopReason}.
   * @param stop - The first declared stop, a server stop.
   * @param opening - The text every form of the failure begins with.
   * @param notHit - The part that says the stop was not hit within the bound.
   * @returns For a registration the adapter does not hold acknowledged, what {@link unacknowledgedText} says; otherwise the registration's status and that the action's request may still be running. Both name the place the stop was requested at when that is not the declared one.
   * @example
   * ```ts
   * this.notHitServerFirstStopReason(stop, opening, notHit) // '…: declared server stop app/actions.ts:12 (registration pending) was not hit within 20 s of the accepted action; the server action's request may still be running …'
   * ```
   */
  private notHitServerFirstStopReason(
    stop: ModuleStop,
    opening: string,
    notHit: string,
  ): string {
    const requested = requestedElsewhere(stop),
      registration = this.registrationStatus(stop)
    // Refused, revoked or without a current receipt: the adapter holds no acknowledged breakpoint for the stop, so its line is not the reason.
    if (isUnacknowledged(registration.status))
      return `${opening}: declared server stop ${this.declaredAt(stop)}${requested ? ` (${requested})` : ''} ${notHit}; ${this.unacknowledgedText(stop, registration)}`
    return `${opening}: declared server stop ${this.declaredAt(stop)} (${requested ? `${requested}, ` : ''}registration ${registration.status}) ${notHit}; the server action's request may still be running (a first compilation after a cold start can take longer), or its line does not execute for this input. Start a new run; if the stop is not hit again, declare a line this action executes.`
  }

  /** Names where the expected stop's own pause is held when the debugger never announced it, for the two deadline texts; such a pause was admitted at the stop's place, so saying the stop was not hit would be wrong. @example this.unannouncedStopPlace(stop) // 'auth.ts:42' */
  unannouncedStopPlace(stop: ModuleStop): string | undefined {
    const held = this.host.participants[stop.participant].stopped
    return held && held.generation === undefined
      ? this.host.placeOf(stop.participant, held.event)
      : undefined
  }

  /**
   * Reads a server stop's registration for the two deadline texts without throwing, so neither claims more than the adapter said; {@link unreachedFirstStopReason} and {@link unreachedNextStopReason} call it when their deadline expires.
   * @param stop - The declared server stop that was not reached.
   * @returns
   * - `pending` until the stop's module loads, `bound` once the adapter verified it
   * - `refused` with the reason the registration read threw, when the adapter refused or revoked it or the breakpoint is gone; and with `movedTo` when the adapter moved it to a place the stop's rule refuses
   * - `unknown` when no current receipt can be read: a newer registration request is unanswered, or no session is selected
   * @example
   * ```ts
   * this.registrationStatus(stop) // { status: 'refused', reason: 'Owned breakpoint was removed before registration' }
   * ```
   */
  private registrationStatus(stop: ModuleStop): RegistrationStatus {
    const session = this.host.participants[stop.participant].selected
    if (!session || !stop.breakpoint) return { status: 'unknown' }
    try {
      return receiptStatus(stop.breakpoint.registration(session))
    } catch (error) {
      return this.refusedStatus(error)
    }
  }

  /**
   * Turns what a registration read threw into the refusal {@link registrationStatus} reports.
   * @param error - What the read threw: the adapter refused or revoked the registration, the breakpoint is gone, or the adapter moved it to a place the stop's rule refuses.
   * @returns `refused` with the thrown reason, and with `movedTo` for an {@link OwnedBreakpointMovedError}.
   * @example
   * ```ts
   * this.refusedStatus(new Error('Owned breakpoint was removed before registration')) // { status: 'refused', reason: 'Owned breakpoint was removed before registration' }
   * ```
   */
  private refusedStatus(error: unknown): RegistrationStatus {
    return {
      status: 'refused',
      reason: thrownMessage(error),
      ...(error instanceof OwnedBreakpointMovedError
        ? { movedTo: error.place }
        : {}),
    }
  }

  /**
   * Words what both deadline texts say for a server stop whose breakpoint the adapter does not hold acknowledged where the stop can use it; {@link unreachedFirstStopReason} and {@link unreachedNextStopReason} append it.
   * @param stop - The declared server stop that was not reached.
   * @param registration - What {@link registrationStatus} read: refused, or without a current receipt.
   * @returns
   * - For a breakpoint the adapter moved to a line the stop's rule refuses: the place, the rule's reason, and that the bound place is what to declare, because a new run would bind it there again
   * - Otherwise what was read, and that only a new run helps, because no other declaration would
   * @example
   * ```ts
   * this.unacknowledgedText(stop, { status: 'unknown' }) // 'the debugger no longer acknowledged its breakpoint (no current registration receipt could be read), so the stop could not pause. Stop this run and start a new one.'
   * ```
   */
  private unacknowledgedText(
    stop: ModuleStop,
    registration: RegistrationStatus,
  ): string {
    // The adapter moved the acknowledged breakpoint to a refused line: the declaration, not the run, is what to change.
    if (registration.status === 'refused' && registration.movedTo)
      return this.movedToRefusedLineText(stop, registration.movedTo)
    const read =
      registration.status === 'refused'
        ? registration.reason
        : 'no current registration receipt could be read'
    return `the debugger no longer acknowledged its breakpoint (${read}), so the stop could not pause. Stop this run and start a new one.`
  }

  /**
   * Words the first form of {@link unacknowledgedText}: the adapter moved a server stop's acknowledged breakpoint to a line the stop's rule refuses.
   * @param stop - The declared server stop that was not reached.
   * @param movedTo - The place the adapter moved the breakpoint to.
   * @returns The place, the rule's reason for refusing its line, and that the bound place is what to declare.
   * @example
   * ```ts
   * this.movedToRefusedLineText(stop, { line: 40, column: 3 }) // 'the debugger moved its breakpoint to 40:3, refused: …, so the stop could not be captured there. Declare the bound place instead (configuration.source), in a citation that covers it.'
   * ```
   */
  private movedToRefusedLineText(
    stop: ModuleStop,
    movedTo: { line: OneBasedLine; column: OneBasedColumn },
  ): string {
    const { line, column } = movedTo
    return `the debugger moved its breakpoint to ${line}:${column}, refused: ${stop.bindingRefusal(line) ?? 'the binding rule refused that line'}, so the stop could not be captured there. Declare the bound place instead (${this.declaredField(stop)}), in a citation that covers it.`
  }

  /**
   * Words the failure of a continuation whose next declared stop never paused, read when that deadline expires (see {@link ConfiguredBrowserRun.beginAfter}).
   * @param stop - The declared stop that was armed inside the continuation.
   * @returns The text that names the stop: paused there without the debugger announcing it, or what {@link notHitNextStopReason} says.
   * @example
   * ```ts
   * this.unreachedNextStopReason(stop) // '... declared stop app/components/sign-in-form.tsx:74 (bound at 75:13) was not hit within 20 s; the bound line, not the declared one, must execute after the preceding continuation'
   * ```
   */
  unreachedNextStopReason(stop: ModuleStop): string {
    if (isRenderStopAfterOperation(stop))
      return this.host.afterOperationNotReachedText(stop)
    const unreached = 'Repository continuation reached no next declared pause',
      opening = `${unreached}: declared stop ${this.declaredAt(stop)}`,
      paused = this.unannouncedStopPlace(stop)
    // The stop's own pause arrived and was admitted, so the line ran; only the debugger's announcement is missing.
    if (paused)
      return `${opening} is paused at ${paused}, but the debugger did not announce that stop within ${ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s of the preceding continuation`
    // The page stands paused under the run's own resume: no line of a declared stop is to blame, and the deadline's text names that pause next.
    if (this.host.openPageResume()) return unreached
    return this.notHitNextStopReason(stop, opening)
  }

  /**
   * Words the failure of a continuation whose next declared stop was not hit; the second half of {@link unreachedNextStopReason}, reached when no pause of that stop is held and the page does not stand paused under the run's own resume.
   * @param stop - The declared stop that was armed inside the continuation.
   * @param opening - The text that names the stop.
   * @returns The text that names the stop and the order rule; for a breakpoint the debugger moved to a later line it names that place and says that this line must run, and for a server stop that is not bound yet what its registration explains ({@link unboundServerNextStopReason}).
   * @example
   * ```ts
   * this.notHitNextStopReason(stop, opening) // '... declared stop app/components/sign-in-form.tsx:74 was not hit within 20 s; its line must execute after the preceding continuation'
   * ```
   */
  private notHitNextStopReason(stop: ModuleStop, opening: string): string {
    const moved = this.movedPlace(stop),
      within = `was not hit within ${ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s`
    if (moved)
      return `${opening} ${boundAt(moved)} ${within}; the bound line, not the declared one, must execute ${turnWordsOf(stop)}`
    return (
      this.unboundServerNextStopReason(stop, opening, within) ??
      `${opening} ${within}; its line must execute ${turnWordsOf(stop)}`
    )
  }

  /**
   * Words the failure of a continuation whose next declared stop is a server stop that is not bound yet and whose registration explains more than the order rule; called by {@link notHitNextStopReason} when the breakpoint did not move.
   * @param stop - The declared stop that was armed inside the continuation.
   * @param opening - The text that names the stop.
   * @param within - The part that says the stop was not hit within the bound.
   * @returns
   * - For a pending registration: that its breakpoint was still pending
   * - For a registration the adapter does not hold acknowledged: what {@link unacknowledgedText} says
   * - `undefined` for a browser stop, a bound server stop and a bound registration: the order rule is what to say
   * @example
   * ```ts
   * this.unboundServerNextStopReason(stop, opening, within) // undefined for a browser stop
   * ```
   */
  private unboundServerNextStopReason(
    stop: ModuleStop,
    opening: string,
    within: string,
  ): string | undefined {
    const registration = this.unboundServerRegistration(stop),
      serverOpening = this.withRequestedPlace(stop, opening)
    if (!registration) return undefined
    if (registration.status === 'pending')
      return `${serverOpening} ${within}; its breakpoint was still pending (the debugger had not verified it in a loaded module), so the line may not be bound or may not have run ${turnWordsOf(stop)}. Start a new run; if the stop is not hit again, declare a line this action executes ${isStopOfOperation(stop) ? 'then' : 'after the preceding stop'}.`
    // Refused, revoked or without a current receipt: the adapter holds no acknowledged breakpoint for the stop.
    if (isUnacknowledged(registration.status))
      return `${serverOpening} ${within}; ${this.unacknowledgedText(stop, registration)}`
    return undefined
  }

  /**
   * Reads the registration of a server stop that is not bound yet, for {@link unboundServerNextStopReason}.
   * @param stop - The declared stop that was not reached.
   * @returns What {@link registrationStatus} reads, or `undefined` for a browser stop and for a server stop that was bound at an earlier pause.
   * @example
   * ```ts
   * this.unboundServerRegistration(stop) // { status: 'pending' }
   * ```
   */
  unboundServerRegistration(stop: ModuleStop): RegistrationStatus | undefined {
    // A server stop is bound only at its pause; until then the order rule would claim more than its registration says.
    return stop.participant === 'server' && !stop.bound
      ? this.registrationStatus(stop)
      : undefined
  }

  /**
   * Adds the place a stop's breakpoint was requested at to a deadline text's opening, for {@link unboundServerNextStopReason}.
   * @param stop - The declared stop that was not reached.
   * @param opening - The text that names the stop.
   * @returns The opening followed by `(requested at L:C)` for a stop requested at another place than declared, otherwise the opening as it is.
   * @example
   * ```ts
   * this.withRequestedPlace(stop, opening) // '… declared stop app/actions.ts:38 (requested at 39:9)'
   * ```
   */
  private withRequestedPlace(stop: ModuleStop, opening: string): string {
    const requested = requestedElsewhere(stop)
    // A server stop that was requested at another place than declared says so, because that place is where its breakpoint waits.
    return requested ? `${opening} (${requested})` : opening
  }

  /**
   * Builds the failure for a declared stop that cannot bind, called by the preparation line check, {@link armStop}, {@link registeredStop} and {@link ConfiguredBrowserRun.inspect}.
   * It appends the frozen map's positions in that stop's citation so the agent can choose another line; they are hints, never bindings.
   * @param stop - The declared stop the failure is about.
   * @param message - What happened, without a trailing period; it already names the stop.
   * @param placement - What a run that goes on without the stop says instead of the message.
   * @returns The error to throw; without hints when the sealed map cannot be scanned.
   * @example
   * ```ts
   * throw this.bindingFailure(stop, this.refusedBindingText(stop, { line: 24, column: 5 }))
   * ```
   */
  bindingFailure(
    stop: ModuleStop,
    message: string,
    placement = message,
  ): Error {
    const position = stop.source,
      anchor = this.host.citationOf(stop)
    try {
      const mapped = stop.verifier.mappedPositions(
        anchor.startLine,
        effectiveSfcCitationEndLine(anchor.endLine, stop.sfcRegion),
        stop.sfcRegion
          ? (line, column) => isPositionAllowedForStop(stop, line, column)
          : undefined,
      )
      const mappedPositions = mapped.positions
      const edgeCount = REPOSITORY_BINDING_HINT_EDGE_LINES,
        nearCount = REPOSITORY_BINDING_HINT_NEAR_LINES
      // Keep the citation's boundaries and the attempted line represented when a long map needs a bounded hint.
      const sampled =
        mappedPositions.length <= edgeCount * 2 + nearCount
          ? mappedPositions
          : [
              ...new Map(
                [
                  ...mappedPositions.slice(0, edgeCount),
                  ...mappedPositions
                    .toSorted(
                      (left, right) =>
                        Math.abs(left.line - position.line) -
                        Math.abs(right.line - position.line),
                    )
                    .slice(0, nearCount),
                  ...mappedPositions.slice(-edgeCount),
                ].map((candidate) => [candidate.line, candidate]),
              ).values(),
            ].sort((left, right) => left.line - right.line)
      const locations = sampled
        .map((candidate) => `${candidate.line}:${candidate.column}`)
        .join(', ')
      const qualifier = mapped.complete ? '' : ' (partial map scan)'
      this.host.evidence.record('breakpoint.mapping-hints', {
        requested: position,
        citation: { startLine: anchor.startLine, endLine: anchor.endLine },
        mappedLineCount: mappedPositions.length,
        returnedLineCount: sampled.length,
        complete: mapped.complete,
      })
      const hints = `. Frozen source map positions in the selected citation${qualifier}: ${locations || 'none'}. These are mapped source positions, not verified debugger bindings or proof that the requested action reaches them.`
      return new StopNotPlacedError(message + hints, placement + hints)
    } catch {
      return new StopNotPlacedError(message, placement)
    }
  }

  /**
   * Tells {@link ConfiguredBrowserRun.bindParsedScript} whether a script the runtime announced is the sealed module of a declared stop.
   * @param stop - A declared stop.
   * @param name - The participant whose runtime announced the script.
   * @param event - The announced script; its URL is read only for a stop of that participant, and is empty for a script without one.
   * @returns `true` for a stop of that participant whose sealed module has the script's URL (and, for an inline page script, the start position of the sealed block).
   * @example
   * ```ts
   * this.isModuleOfStop(stop, 'server', event) // false for a script without a URL: it is no stop's module
   * ```
   */
  isModuleOfStop(
    stop: ModuleStop,
    name: Participant,
    event: Protocol.Debugger.ScriptParsedEvent,
  ): boolean {
    if (stop.participant !== name || !event.url) return false
    // An inline page script is announced under the page's URL: only the block that starts where the sealed one does is the stop's module.
    const start = stop.bundle.scriptStart
    if (
      start !== undefined &&
      (event.startLine !== start.line || event.startColumn !== start.column)
    )
      return false
    return this.host.adapter
      ? this.host.adapter.isScriptOfModule(stop.bundle.scriptUrl, event.url)
      : sameScriptUrl(stop.bundle.scriptUrl, event.url)
  }
}
