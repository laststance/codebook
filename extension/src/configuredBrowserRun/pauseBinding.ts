import type { DebugProtocol } from '@vscode/debugprotocol'
import type { Protocol } from 'devtools-protocol'
import * as vscode from 'vscode'
import type { z } from 'zod'

import {
  REPOSITORY_ANNOUNCED_PAUSE_RESUME_LIMIT_MS,
  SOURCE_BOUND_PAUSE_WAIT_DESCRIPTION,
} from '../constants'
import type { OneBasedColumn, OneBasedLine, Participant } from '../domainTypes'
import { verifiedLineSchema } from '../ownedRepositoryBreakpoint'
import { CAPTURE_TIMEOUT_MS } from '../runtimeSupport/constants'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { CompletedBindingPlace } from '../utils/completeBindingPlace'
import type {
  DebugParticipant,
  ModuleStop,
} from '../utils/configuredBrowserRunHelpers'
import {
  bindingReceiptSchema,
  pausedServerBindingSchema,
  sourceTermsOf,
} from '../utils/configuredBrowserRunHelpers'
import { declaredAndArmedPlace } from '../utils/declaredAndArmedPlace'
import { describeCdpPause } from '../utils/describeCdpPause'
import { isPauseAtStop } from '../utils/isPauseAtStop'
import {
  frameAttributionOf,
  hasTopFrameInScriptOf,
  isAcknowledgedInSource,
  isBoundAt,
  isBoundAtHeldColumn,
  isPauseInModuleOf,
  moduleOf,
} from '../utils/stopPlacementRules'
import { isStopOfOperation } from '../utils/stopTurnRules'

import type { PauseBindingHost } from './pauseBindingHost'

/**
 * Finds where the program stands when an accepted stop pauses, and binds a stop whose place the debugger names only then.
 *
 * {@link ConfiguredBrowserRun} asks it while it takes a pause; the rules of the place are {@link StopBinding}'s. It changes the stop and the participant it is handed, never a field of the run.
 *
 * @example
 * private readonly pauseBinding = new PauseBinding(createPauseBindingHost(this))
 */
export class PauseBinding {
  constructor(private readonly host: PauseBindingHost) {}

  /**
   * Waits for the runtime's word on a pause that the run has accepted as a declared stop's, because the debugger named the stop's breakpoint.
   * Why it exists: every read that looks for the place of that pause has a bound of its own, {@link CAPTURE_TIMEOUT_MS} at most, while the runtime's word on a busy computer can come later than that ({@link RuntimePauses}). So those bounds begin once it has spoken.
   * Called by {@link ConfiguredBrowserRun.inspect} first. Meanwhile a pause of the other participant waits its turn, as it does while the learner reads.
   * @param name - The participant whose `stopped` was accepted.
   * @returns `true` when the pause can be looked for, also where the debugger has told that it goes on: js-debug sends `continued` and `stopped` when it reads the stack of one pause anew, so {@link pauseOfAcceptedStop} decides then; `false` when the run has ended.
   * @example if (!(await this.pauseBinding.isToBeBound('browser'))) return
   */
  async isToBeBound(name: Participant): Promise<boolean> {
    const { host } = this,
      participant = host.participants[name]
    const isHeard = (): boolean => {
      // A page that stands in its copy of a server stop's file goes on by itself: the stop's own pause comes after that.
      const standing = host.runtimePauses.at(name)
      if (standing && !host.isAdaptersPagePause(name, standing)) return true
      return (
        participant.stopped !== undefined ||
        // The debugger can take its own pause at the first line of the stop's file for the stop.
        participant.unannouncedPause?.expectedStops.some(
          (stop) => this.pauseHeldForStop(stop) !== undefined,
        ) === true
      )
    }
    const news = await host.runtimePauses.newsOf(
      participant.selected!,
      name,
      () => {
        if (isHeard()) return 'standing'
        return participant.deferredRefresh ? 'gone-on' : undefined
      },
    )
    return news !== undefined
  }

  /**
   * Finds the runtime pause that belongs to an accepted debugger stop, called by {@link ConfiguredBrowserRun.inspect}.
   * It looks once the runtime has spoken ({@link isToBeBound}), so its bound is for what is read then; it takes only a pause at the stop's place (its bound line, or before that is known its declared line or a line its rule accepts), which {@link ConfiguredBrowserRun.admitPause} stored. A pause held on a browser stop's bound line at another column is taken at once when the binding, read again, names that column ({@link pauseAtMovedColumn}); every other held pause is judged only when the wait has ended.
   * @param stop - The declared stop whose `stopped` was accepted.
   * @returns The stop's pause, not yet bound to a generation.
   * @throws The wait's timeout when no pause arrives at the stop's place and no pause held while the stop was expected stayed elsewhere in its module.
   * @example
   * ```ts
   * const stopped = await this.pauseOfAcceptedStop(stop)
   * ```
   */
  async pauseOfAcceptedStop(
    stop: ModuleStop,
  ): Promise<NonNullable<DebugParticipant['stopped']>> {
    const participant = this.host.participants[stop.participant]
    // The held pause whose column was already compared with the binding read again; one read per held pause is enough.
    let comparedPause: Protocol.Debugger.PausedEvent | undefined
    try {
      return await waitUntil(
        async () => {
          // A pause held since before the stop's turn that outlasted the adapter's bound is not about to be resumed; the wait ends with its text.
          this.assertNoOverdueEarlyPause(stop)
          const candidate = this.unboundPauseInModule(participant, stop)
          if (candidate) return candidate
          const held = this.pauseHeldForStop(stop)
          if (!held || held.event === comparedPause) return undefined
          comparedPause = held.event
          return this.pauseAtMovedColumn(stop, held)
        },
        SOURCE_BOUND_PAUSE_WAIT_DESCRIPTION,
        CAPTURE_TIMEOUT_MS,
        this.host.abort.signal,
      )
    } catch (error) {
      // The stop's pause may have been taken just as the wait ended, when a judgement by break locations accepted its place ({@link ConfiguredBrowserRun.admitPauseHeldFor}); otherwise an announced pause that stayed elsewhere in the stop's module since its turn began is judged by the binding and frame checks, which say what is wrong.
      const held =
        this.unboundPauseInModule(participant, stop) ??
        this.adoptPauseHeldInModule(stop)
      if (held) return held
      throw this.unreachedPauseFailure(stop, error)
    }
  }

  /**
   * Ends the wait of {@link pauseOfAcceptedStop} when a pause held since before the stop's turn outlasted the adapter's bound; each look of that wait asks it first.
   * @param stop - The declared stop whose `stopped` was accepted.
   * @throws The text of {@link earlyPauseFailure} when such a pause is held for longer than {@link REPOSITORY_ANNOUNCED_PAUSE_RESUME_LIMIT_MS}.
   * @example
   * ```ts
   * this.assertNoOverdueEarlyPause(stop) // returns while no pause from before the stop's turn is held
   * ```
   */
  private assertNoOverdueEarlyPause(stop: ModuleStop): void {
    const early = this.pauseHeldBeforeTurn(stop)
    if (
      early &&
      performance.now() - early.heldAtMs >
        REPOSITORY_ANNOUNCED_PAUSE_RESUME_LIMIT_MS
    )
      throw this.earlyPauseFailure(stop, early)
  }

  /**
   * Reads the pause {@link ConfiguredBrowserRun.admitPause} stored for a participant when it is the one an accepted stop waits for, for each look of {@link pauseOfAcceptedStop}.
   * @param participant - The stop's participant.
   * @param stop - The declared stop whose `stopped` was accepted.
   * @returns The stored pause while it is bound to no generation yet and its top frame is in the stop's script; `undefined` otherwise.
   * @example
   * ```ts
   * this.unboundPauseInModule(this.host.participants.server, stop) // undefined until the runtime pause of the stop arrived
   * ```
   */
  private unboundPauseInModule(
    participant: DebugParticipant,
    stop: ModuleStop,
  ): DebugParticipant['stopped'] {
    const candidate = participant.stopped
    if (!candidate || candidate.generation !== undefined) return undefined
    return hasTopFrameInScriptOf(candidate.event, stop) ? candidate : undefined
  }

  /**
   * Chooses what {@link pauseOfAcceptedStop} fails with when its wait ended and no held pause could be adopted.
   * @param stop - The declared stop whose `stopped` was accepted.
   * @param error - What ended the wait.
   * @returns The text of {@link earlyPauseFailure} when the run was not aborted and a pause from before the stop's turn is held; otherwise `error` itself.
   * @example
   * ```ts
   * throw this.unreachedPauseFailure(stop, error)
   * ```
   */
  private unreachedPauseFailure(stop: ModuleStop, error: unknown): unknown {
    // A pause that came before the stop's turn is never adopted; the failure says that the line ran early instead of naming the wait.
    const early = this.host.abort.signal.aborted
      ? undefined
      : this.pauseHeldBeforeTurn(stop)
    if (early) return this.earlyPauseFailure(stop, early)
    // A pause held in another layer's copy of the module that was never usable says so instead of naming the wait.
    return (
      (this.host.abort.signal.aborted
        ? undefined
        : this.unusableInstanceFailure(stop)) ?? error
    )
  }

  /**
   * Words the failure of an accepted stop whose pause is held in a script of its module for another webpack layer that Codebook could not use, for {@link unreachedPauseFailure}: the copy's text was not read in time or was refused, so the pause cannot be placed and the wait would end as a bare timeout.
   * @param stop - The declared stop whose `stopped` was accepted.
   * @returns The failure naming the script and the reason; `undefined` when no pause held for this stop lies in such a script.
   * @example
   * ```ts
   * this.unusableInstanceFailure(stop)?.message // 'Declared stop app/auth.ts:18 paused at … in script 1904 …, another webpack layer's copy of its module that Codebook could not use: Timed out waiting for the text of script 1904.'
   * ```
   */
  private unusableInstanceFailure(stop: ModuleStop): Error | undefined {
    const held = this.host.participants[stop.participant].unannouncedPause,
      scriptId = held?.event.callFrames[0]?.location.scriptId,
      unusable =
        scriptId === undefined
          ? undefined
          : stop.unusableInstances.get(scriptId)
    if (!held?.expectedStops.includes(stop) || !unusable) return undefined
    return new Error(
      `Declared stop ${this.host.stopBinding.declaredAt(stop)} paused at ${this.host.placeOf(stop.participant, held.event)} in script ${scriptId} (${unusable.url}), another webpack layer's copy of its module that Codebook could not use: ${unusable.reason}. That pause is no observation of this stop; start a new run`,
    )
  }

  /**
   * Takes a pause held for an accepted browser stop on its bound line at another column as that stop's pause without waiting for the bound of {@link pauseOfAcceptedStop}, when the debugger moved the stop's binding to that column after it was armed.
   * The binding is read again once: only when it names the held pause's column is the pause the announced one. A binding the editor answers without a column (a stop requested at column 1, after the adapter's news) takes the column the adapter itself reported, never the held pause's own, which would prove nothing ({@link StopBinding.completedPlace}). A pause the debugger makes for itself at another statement of that line leaves the binding where it was and keeps waiting for its resume, and a held pause on any other line is judged when the wait has ended ({@link adoptPauseHeldInModule}).
   * @param stop - The declared stop whose `stopped` was accepted.
   * @param held - The pause held for that stop in its module ({@link pauseHeldForStop}).
   * @returns
   * - The adopted pause, when the re-read binding is on the stop's bound line at the held pause's column and the pause is still held
   * - `undefined` for a server stop, a pause on another line, a binding that did not move to the pause's column or could not be read, and a pause that was resumed while the binding was read
   * @example
   * ```ts
   * await this.pauseAtMovedColumn(stop, held) // the stop armed at 22:5 whose breakpoint and pause are now at 22:12 is taken at once
   * ```
   */
  private async pauseAtMovedColumn(
    stop: ModuleStop,
    held: NonNullable<DebugParticipant['unannouncedPause']>,
  ): Promise<DebugParticipant['stopped']> {
    const participant = this.host.participants[stop.participant],
      location = this.heldLocationOnBoundLine(stop, held)
    if (!location) return undefined
    // A binding that cannot be read now decides nothing: the pause stays held and the end of the wait judges it. The read has the wait's own bound, so an adapter that does not answer cannot hold the wait past it.
    const binding = this.host.stopBinding.completedPlace(
      stop,
      verifiedLineSchema.safeParse(
        await awaitResponse(
          participant.selected!.getDebugProtocolBreakpoint(
            stop.breakpoint!.breakpoint,
          ),
          'held browser binding',
          this.host.abort.signal,
          CAPTURE_TIMEOUT_MS,
        ).catch(() => undefined),
      ).data,
    )
    // The pause may have been resumed while the binding was read.
    if (
      participant.unannouncedPause !== held ||
      !isBoundAtHeldColumn(stop, binding, location)
    )
      return undefined
    return this.adoptPauseHeldInModule(stop)
  }

  /**
   * Gives the place of a held pause only when the binding of its stop can have moved to it, as the first check of {@link pauseAtMovedColumn} before the binding is read again.
   * @param stop - The declared stop whose `stopped` was accepted.
   * @param held - The pause held for that stop in its module.
   * @returns The generated location of the pause's top frame for a bound browser stop paused on its bound line; `undefined` for a server stop, a stop without a binding, and a pause without a frame or on another line.
   * @example
   * ```ts
   * this.heldLocationOnBoundLine(stop, held) // { scriptId: '12', lineNumber: 21, columnNumber: 11 }
   * ```
   */
  private heldLocationOnBoundLine(
    stop: ModuleStop,
    held: NonNullable<DebugParticipant['unannouncedPause']>,
  ): Protocol.Debugger.Location | undefined {
    // Only a browser stop has a binding from arming that can move along its line; a pause on another line waits for the bound.
    if (stop.participant !== 'browser' || !stop.bound) return undefined
    return this.locationOfPauseAtStop(stop, held)
  }

  /**
   * Gives the place of a held pause when it is on its stop's line, for {@link heldLocationOnBoundLine} once the stop is known to be a bound browser stop.
   * @param stop - The declared stop whose `stopped` was accepted.
   * @param held - The pause held for that stop in its module.
   * @returns The generated location of the pause's top frame, or `undefined` for a pause without a frame or on another line.
   * @example
   * ```ts
   * this.locationOfPauseAtStop(stop, held) // undefined for a pause one line below the bound line
   * ```
   */
  private locationOfPauseAtStop(
    stop: ModuleStop,
    held: NonNullable<DebugParticipant['unannouncedPause']>,
  ): Protocol.Debugger.Location | undefined {
    const location = held.event.callFrames[0]?.location
    return location &&
      isPauseAtStop(
        held.event,
        this.host.pauseTarget(stop, moduleOf(stop, location.scriptId)),
      )
      ? location
      : undefined
  }

  /**
   * Finds a pause in an accepted stop's module that was held before that stop's turn, for {@link pauseOfAcceptedStop}: its line ran before the input was sent or before the preceding continuation was requested.
   * The debug adapter's own pause at the first position of that module ({@link ConfiguredBrowserRun.isPageEntryPause}) is not such a pause: no line of the stop ran, the adapter resumes it once it has read the module's source map, and its resume is measured by the adapter's own bound ({@link ConfiguredBrowserRun.adapterPauseLimitMs}).
   * @param stop - The declared stop whose `stopped` was accepted.
   * @returns The held pause, or `undefined` when none is held, it is the adapter's own pause at the module's first position, or it was held during the stop's turn or in another script.
   * @example
   * ```ts
   * this.pauseHeldBeforeTurn(stop) // the pause of a re-render that ran while the stop was being armed
   * ```
   */
  private pauseHeldBeforeTurn(
    stop: ModuleStop,
  ): DebugParticipant['unannouncedPause'] {
    const held = this.host.participants[stop.participant].unannouncedPause
    // The adapter's own pause at the module's first position is no early run of the stop's line.
    if (!held || this.host.isPageEntryPause(stop.participant, held.event))
      return undefined
    return this.isHeldBeforeTurnOf(stop, held) ? held : undefined
  }

  /** Tells {@link pauseHeldBeforeTurn} whether a held pause lies in a stop's module and was held while that stop was not expected. @example this.isHeldBeforeTurnOf(stop, held) // true for the pause of a re-render that ran while the stop was being armed */
  private isHeldBeforeTurnOf(
    stop: ModuleStop,
    held: NonNullable<DebugParticipant['unannouncedPause']>,
  ): boolean {
    return (
      !held.expectedStops.includes(stop) && isPauseInModuleOf(held.event, stop)
    )
  }

  /** Words the failure of an accepted stop whose only pause came before its turn, so the agent learns that the line ran early instead of reading a timeout. @example this.earlyPauseFailure(stop, held).message // 'Declared stop app/components/form.tsx:22 paused at app/components/form.tsx:22 before its turn: …' */
  private earlyPauseFailure(
    stop: ModuleStop,
    held: NonNullable<DebugParticipant['unannouncedPause']>,
  ): Error {
    // The stops of an operation are watched from its input on. A later stop of versions 1 and 2 is armed inside the continuation, before its resume is requested, so its line can run in that window as well as earlier.
    const [turn, remedy] =
      this.host.stopIndex === 0 || isStopOfOperation(stop)
        ? ['the input was sent', 'the input']
        : [
            'the preceding continuation was requested (while this stop was being armed, or earlier)',
            'the preceding stop continues',
          ]
    return new Error(
      `Declared stop ${this.host.stopBinding.declaredAt(stop)} paused at ${this.host.placeOf(stop.participant, held.event)} before its turn: its line ran before ${turn}, so that pause is no observation of this stop; declare a line that runs only after ${remedy}`,
    )
  }

  /**
   * Adopts a pause that stayed elsewhere in an accepted stop's module as that stop's pause, called by {@link pauseOfAcceptedStop} after its wait ended and by {@link pauseAtMovedColumn} as soon as the binding read again names the held pause's column.
   * The adapter resumes its own pauses within milliseconds, so a pause that outlasted the wait in the stop's own module, held while that stop was the expected one, is the announced one: a binding on another line, or another breakpoint in that file. A pause in any other script, or one held before the stop's turn, is left alone (see {@link pauseHeldForStop}).
   * @param stop - The declared stop whose `stopped` was accepted.
   * @returns The adopted pause, or `undefined` when the run was cancelled or no such pause is held.
   * @example
   * ```ts
   * const held = this.adoptPauseHeldInModule(stop) // then inspect reports "bound at 24:5, refused: …"
   * ```
   */
  private adoptPauseHeldInModule(
    stop: ModuleStop,
  ): DebugParticipant['stopped'] {
    const participant = this.host.participants[stop.participant],
      held = this.pauseHeldForStop(stop)
    if (this.host.abort.signal.aborted || !held) return undefined
    participant.unannouncedPause = undefined
    participant.stopped = { event: held.event, adopted: true }
    // The evidence must show that this stop's pause was taken from a held one, not admitted on its line.
    this.host.evidence.record('cdp.held-pause-adopted', {
      participant: stop.participant,
      ...describeCdpPause(held.event, participant.scriptUrls),
      place: this.host.placeOf(stop.participant, held.event),
      declared: this.host.stopBinding.declaredAt(stop),
    })
    return participant.stopped
  }

  /**
   * Finds the held pause that {@link adoptPauseHeldInModule} may take as an accepted stop's pause: one that arrived in the stop's module while that stop was the expected one.
   * A pause held before the stop's turn (the other participant running the line while the next stop is armed, before its continuation is requested) can be on the declared line itself; adopting it would report an observation made before the continuation as one made after it.
   * @param stop - The declared stop whose `stopped` was accepted.
   * @returns
   * - The held pause, when it was held for this stop in its module and the sealed map does not place it in another original
   * - `undefined` otherwise, including a pause held before the stop's turn and one in another original of the same script
   * @example
   * ```ts
   * this.pauseHeldForStop(stop) // undefined for a pause held between the previous snapshot and its continuation
   * ```
   */
  pauseHeldForStop(stop: ModuleStop): DebugParticipant['unannouncedPause'] {
    const held = this.host.participants[stop.participant].unannouncedPause
    return held?.expectedStops.includes(stop) &&
      this.isPauseInOriginalOf(held.event, stop)
      ? held
      : undefined
  }

  /**
   * Tells {@link pauseHeldForStop} whether a held pause lies in a stop's module and in its original file.
   * @param event - The held pause.
   * @param stop - The declared stop the pause was held for.
   * @returns `true` when the pause's top frame is in the stop's script and the sealed map does not place it in another original; `false` for a pause without a frame.
   * @example
   * ```ts
   * this.isPauseInOriginalOf(held.event, stop) // false for a pause in another original of the same bundle
   * ```
   */
  private isPauseInOriginalOf(
    event: Protocol.Debugger.PausedEvent,
    stop: ModuleStop,
  ): boolean {
    const location = event.callFrames[0]?.location
    // A bundle can hold several originals in one script; a pause the sealed map places in another original cannot be this stop's binding.
    if (!isPauseInModuleOf(event, stop) || !location) return false
    return !moduleOf(stop, location.scriptId).verifier.isInAnotherOriginal(
      location,
    )
  }

  /**
   * Reads where the editor has a server stop's owned breakpoint at the stop's pause, for {@link ConfiguredBrowserRun.inspect}: a registration that was pending while the stop was armed names its place only now. The answer is journaled as `breakpoint.pause-binding`, with `columnFrom` when the editor answered no column and it was taken from the adapter's report or the paused frame ({@link StopBinding.completedPlace}).
   * @param stop - The paused server stop.
   * @param pause - The identity of its pause, for the journal.
   * @param breakpointId - The adapter's id of the acknowledged registration, which the binding must carry.
   * @param pausedAt - The generated place of the paused top frame.
   * @param current - Throws when the pause is no longer the inspected one; asked once the editor answered, before the answer is journaled or judged.
   * @returns The binding's line and column, and where the column came from.
   * @throws "Pending server breakpoint did not bind to the captured source" when the answer is unverified, under another id, in another file, or names no column and neither the adapter nor the paused frame names one on its line; and when the editor answers nothing and the adapter's own acknowledgement cannot stand in ({@link adapterAcknowledgedBinding}).
   * @example
   * ```ts
   * await this.serverBindingAtPause(stop, pause, 0, pausedAt, current) // { line: 32, column: 11, columnFrom: 'adapter' } for an answer { id: 0, verified: true, line: 32 }
   * ```
   */
  async serverBindingAtPause(
    stop: ModuleStop,
    pause: PauseIdentity,
    breakpointId: number,
    pausedAt: Protocol.Debugger.Location | undefined,
    current: () => void,
  ): Promise<CompletedBindingPlace> {
    const editorAnswer = await awaitResponse(
      this.host.participants[
        stop.participant
      ].selected!.getDebugProtocolBreakpoint(stop.breakpoint!.breakpoint),
      'paused server binding',
      this.host.abort.signal,
    )
    current()
    // VS Code 1.145 can answer nothing for a while right after a stop (C94-L1); the adapter's own verified acknowledgement of the same breakpoint then decides.
    const fromAdapter =
      editorAnswer === undefined
        ? this.adapterAcknowledgedBinding(stop, breakpointId)
        : undefined
    const answered = editorAnswer ?? fromAdapter
    const place = this.ownedBindingPlace(stop, answered, breakpointId, pausedAt)
    this.journalPauseBinding(stop, pause, breakpointId, editorAnswer, place, {
      fromAdapter,
    })
    if (!place)
      throw new Error(
        'Pending server breakpoint did not bind to the captured source',
      )
    return place
  }

  /**
   * Reads the place of a server stop's binding from what the editor answered at its pause when that answer is the acknowledged breakpoint in the cited file, for {@link serverBindingAtPause}.
   * @param stop - The paused server stop.
   * @param answered - What the editor answered for the stop's owned breakpoint.
   * @param breakpointId - The adapter's id of the acknowledged registration.
   * @param pausedAt - The generated place of the paused top frame.
   * @returns The binding's whole place ({@link StopBinding.completedPlace}); `undefined` for an absent or unverified answer, another id, another file, and a binding whose column nothing names.
   * @example
   * ```ts
   * this.ownedBindingPlace(stop, { id: 7, verified: true, line: 32, column: 11 }, 0, pausedAt) // undefined: another breakpoint's id
   * ```
   */
  private ownedBindingPlace(
    stop: ModuleStop,
    answered: unknown,
    breakpointId: number,
    pausedAt: Protocol.Debugger.Location | undefined,
  ): CompletedBindingPlace | undefined {
    const parsed = pausedServerBindingSchema.safeParse(answered)
    if (
      !parsed.success ||
      !isAcknowledgedInSource(stop, parsed.data, breakpointId)
    )
      return undefined
    return this.host.stopBinding.completedPlace(stop, parsed.data, pausedAt)
  }

  /**
   * Gives the adapter's own verified acknowledgement of a server stop's owned breakpoint in the shape the editor answers it, for {@link serverBindingAtPause} when the editor answered nothing at the pause.
   * Why it exists: VS Code 1.145.2 answers `getDebugProtocolBreakpoint` with nothing for a few hundred milliseconds or more right after the first stop that follows a re-registration under a burst of the adapter's `breakpoint` news (Cycle 0095, C94-L1), while the run's own channel already holds the adapter's reply and news for that breakpoint ({@link OwnedRepositoryBreakpoint.adapterVerifiedPlace}).
   * @param stop - The paused server stop.
   * @param breakpointId - The adapter's id of the acknowledged registration.
   * @returns The binding `{ id, verified: true, line, column }`; `undefined` when the owned breakpoint is no longer in the editor (the learner removed it), the adapter has no verified place for it (pending, refused, or unverified by later news), or a re-registration was acknowledged under another id while the editor was asked.
   * @example
   * this.adapterAcknowledgedBinding(stop, 2) // => { id: 2, verified: true, line: 296, column: 22 }
   */
  private adapterAcknowledgedBinding(
    stop: ModuleStop,
    breakpointId: number,
  ): z.infer<typeof pausedServerBindingSchema> | undefined {
    const owned = stop.breakpoint!
    // A breakpoint the learner removed from the editor has no binding to stand in for, whatever the adapter last reported.
    if (
      !vscode.debug.breakpoints.some(
        (breakpoint) => breakpoint.id === owned.breakpoint.id,
      )
    )
      return undefined
    // The tracker gives a place only while the standing registration is still acknowledged under this id, and takes news only for that id in the owned file, so the place belongs to this id and file.
    const verified = owned.adapterVerifiedPlace(
      this.host.participants[stop.participant].selected!,
      breakpointId,
    )
    return verified && { id: breakpointId, verified: true, ...verified }
  }

  /**
   * Journals what the editor answered for a server stop's owned breakpoint at its pause as `breakpoint.pause-binding`, for {@link serverBindingAtPause}, before that answer is judged.
   * @param stop - The paused server stop.
   * @param pause - The identity of its pause.
   * @param breakpointId - The adapter's id of the acknowledged registration.
   * @param answered - What the editor answered.
   * @param place - The binding's whole place when the answer was taken; its `columnFrom` is journaled when the column did not come from the answer itself.
   * @param standIn - `fromAdapter`: the adapter's acknowledgement that stood in for an editor that answered nothing ({@link adapterAcknowledgedBinding}); journaled as `takenFrom: 'adapter'` with that binding, so the entry still says the editor answered nothing.
   * @example
   * ```ts
   * this.journalPauseBinding(stop, pause, 0, { id: 0, verified: true, line: 32 }, { line: 32, column: 11, columnFrom: 'adapter' }, {})
   * ```
   */
  private journalPauseBinding(
    stop: ModuleStop,
    pause: PauseIdentity,
    breakpointId: number,
    answered: unknown,
    place: CompletedBindingPlace | undefined,
    standIn: { fromAdapter?: z.infer<typeof pausedServerBindingSchema> },
  ): void {
    const receipt = bindingReceiptSchema.safeParse(answered)
    this.host.evidence.record('breakpoint.pause-binding', {
      participant: stop.participant,
      sessionId: pause.sessionId,
      expected: {
        id: breakpointId,
        line: stop.source.line,
        column: stop.source.column,
        path: stop.bundle.sourcePath,
      },
      ...declaredAndArmedPlace(
        sourceTermsOf(stop).declared,
        sourceTermsOf(stop).armed,
      ),
      returned: this.describeAnswer(answered, receipt.success),
      observed: receipt.success ? receipt.data : undefined,
      // The editor answered nothing and the adapter's own acknowledgement stood in: the entry names it apart from the editor's answer.
      ...(standIn.fromAdapter
        ? { takenFrom: 'adapter', adapter: standIn.fromAdapter }
        : {}),
      // The editor answered no column: the entry says where the run took it from.
      ...(place && place.columnFrom !== 'binding'
        ? { completedColumn: place.column, columnFrom: place.columnFrom }
        : {}),
    })
  }

  /** Names what the editor answered for a binding in the journal entry of {@link journalPauseBinding}. @example this.describeAnswer(undefined, false) // 'absent' */
  private describeAnswer(
    answered: unknown,
    isReadable: boolean,
  ): 'absent' | 'parsed' | 'malformed' {
    if (answered === undefined) return 'absent'
    return isReadable ? 'parsed' : 'malformed'
  }

  /**
   * Binds a paused browser stop at its pause when it was adopted away from the binding verified at arming or was armed before its module and has none yet, for {@link ConfiguredBrowserRun.inspect}.
   * The debugger may have moved a verified binding since arming, so it is read again and named; a stop armed before its module ({@link StopBinding.armBrowserEntryStop}) takes the place the editor names or, when the editor names none, the place of the paused frame. For a stop not bound yet, a place whose column was only borrowed from the paused frame ({@link CompletedBindingPlace}) counts only when {@link ownedPausedPlaceOf} confirms the owned breakpoint caused the pause; a column the editor or the adapter named is taken as it is.
   * @param stop - The paused browser stop.
   * @param stopped - The accepted pause, whose `adopted` flag says whether it was adopted away from the verified binding.
   * @param pausedAt - The generated place of the paused top frame.
   * @param current - Throws when the pause is no longer the inspected one; asked after every wait.
   * @throws What {@link bindAtPause} throws for a refused place.
   * @example await this.bindBrowserStopAtPause(stop, stopped, pausedAt, current)
   */
  async bindBrowserStopAtPause(
    stop: ModuleStop,
    stopped: { adopted?: boolean },
    pausedAt: Protocol.Debugger.Location | undefined,
    current: () => void,
  ): Promise<void> {
    if (!stopped.adopted && stop.bound) return
    const read = await this.movedBrowserBinding(stop, pausedAt)
    // A stop not bound yet whose editor binding borrowed its column from the paused frame has nothing of its own at that column: a learner's breakpoint at another column of the line would pass for it, so only a confirmed owned pause lends it.
    const isBorrowedFromPause =
      !stop.bound && read?.columnFrom === 'paused-frame'
    const moved = isBorrowedFromPause
      ? this.ownedPausedPlaceOf(stop, pausedAt)
      : (read ??
        (stop.bound ? undefined : this.ownedPausedPlaceOf(stop, pausedAt)))
    current()
    if (moved) await this.bindAtPause(stop, moved, pausedAt, current)
  }

  /**
   * Gives the place of the paused frame as the binding of a browser stop that is not bound yet, only when the run's own breakpoint is confirmed as the one that paused, for {@link bindBrowserStopAtPause}.
   * Why it exists: a learner's own breakpoint at another column of the declared line pauses on that line too, and the paused frame alone must not become the declared stop's binding. The confirmation is the `stopped` event naming the owned breakpoint's acknowledged id, or the adapter's verified place of that breakpoint being the paused place.
   * @param stop - The paused browser stop, not bound yet.
   * @param pausedAt - The generated place of the paused top frame.
   * @returns The paused place when the owned breakpoint is confirmed; `undefined` when nothing confirms it (the pause then fails the frame check like any pause that is not at the stop's bound place).
   * @example this.ownedPausedPlaceOf(stop, pausedAt) // undefined for a pause at another column than the owned breakpoint's verified one that names no owned id
   */
  private ownedPausedPlaceOf(
    stop: ModuleStop,
    pausedAt: Protocol.Debugger.Location | undefined,
  ): { line: OneBasedLine; column: OneBasedColumn } | undefined {
    const participant = this.host.participants.browser
    const session = participant.selected
    const paused = this.pausedPlaceOf(stop, pausedAt)
    if (!paused || !session || !stop.breakpoint) return undefined
    const ownedId = stop.breakpoint.acknowledgedId(session)
    const verified = stop.breakpoint.verifiedPlace(session)
    const isNamed =
      ownedId !== undefined && participant.hitBreakpointIds?.includes(ownedId)
    const isVerifiedHere =
      verified?.line === paused.line && verified.column === paused.column
    return isNamed || isVerifiedHere ? paused : undefined
  }

  /**
   * Gives the place a stop is at when the editor named no binding for it at its pause: the sealed map's place of the paused top frame, for a browser stop armed before its module was parsed ({@link StopBinding.armBrowserEntryStop}).
   * @param stop - The paused browser stop, not bound yet.
   * @param pausedAt - The generated place of the paused top frame.
   * @returns The one-based source line and column; `undefined` for a pause the map places nowhere, which {@link assertFrameAtBoundPosition} then refuses.
   * @example this.pausedPlaceOf(stop, { lineNumber: 31, columnNumber: 12 }) // { line: 14, column: 5 }
   */
  private pausedPlaceOf(
    stop: ModuleStop,
    pausedAt: Protocol.Debugger.Location | undefined,
  ): { line: OneBasedLine; column: OneBasedColumn } | undefined {
    return pausedAt && this.host.stopBinding.sourcePlaceOf(stop, pausedAt)
  }

  /**
   * Reads a browser stop's binding again at a pause that was adopted away from the binding verified at arming, for {@link ConfiguredBrowserRun.inspect}: the debugger may have moved that binding since.
   * @param stop - The paused browser stop, bound at arming.
   * @param pausedAt - The generated place of the paused top frame.
   * @returns The binding's whole place ({@link StopBinding.completedPlace}) when it is another place than the stop is bound at; `undefined` when the binding stands where it was, is unverified, or names no column and nothing names one on its line.
   * @example
   * ```ts
   * await this.movedBrowserBinding(stop, pausedAt) // { line: 23, column: 5, columnFrom: 'adapter' } for a stop bound at 22:3 that the debugger moved
   * ```
   */
  private async movedBrowserBinding(
    stop: ModuleStop,
    pausedAt: Protocol.Debugger.Location | undefined,
  ): Promise<CompletedBindingPlace | undefined> {
    const answered = await awaitResponse(
      this.host.participants[
        stop.participant
      ].selected!.getDebugProtocolBreakpoint(stop.breakpoint!.breakpoint),
      'paused browser binding',
      this.host.abort.signal,
    )
    const place = this.host.stopBinding.completedPlace(
      stop,
      verifiedLineSchema.safeParse(answered).data,
      pausedAt,
    )
    return place && !isBoundAt(stop, place) ? place : undefined
  }

  /**
   * Binds a paused stop at a binding first known, or found moved, at its pause, for the two branches of {@link ConfiguredBrowserRun.inspect}: the stop's rule judges the place, also by the debugger's own break locations up to where the program stands ({@link StopBinding.acceptsByBreakLocations}).
   * @param stop - The paused stop.
   * @param place - Where the debugger has the stop's breakpoint now.
   * @param pausedAt - The generated place of the paused top frame.
   * @param current - Throws when the pause is no longer the inspected one; asked after every wait.
   * @throws The binding failure that names the declared stop, the place and the rule's reason ({@link StopBinding.refusedBindingText}) for a refused place, and the failure of {@link StopBinding.bindBoundPlace} for a place an earlier stop already bound.
   * @example
   * ```ts
   * await this.bindAtPause(stop, { line: 32, column: 11 }, pausedAt, current)
   * ```
   */
  async bindAtPause(
    stop: ModuleStop,
    place: { line: OneBasedLine; column: OneBasedColumn },
    pausedAt: Protocol.Debugger.Location | undefined,
    current: () => void,
  ): Promise<void> {
    // The owned breakpoint is verified in the cited file but on a line the stop's rule refuses, also by the debugger's own break locations: name where it landed and why so the declaration can be corrected.
    const accepted = await this.host.stopBinding.acceptsByBreakLocations(
      stop,
      place,
      pausedAt,
    )
    current()
    if (!accepted)
      throw this.host.stopBinding.bindingFailure(
        stop,
        this.host.stopBinding.refusedBindingText(stop, place),
      )
    this.host.stopBinding.bindBoundPlace(stop, place)
    await this.host.stopBinding.journalSlidePastPausableLine(stop, place)
    current()
  }

  /**
   * Takes the paused frame's place as a server stop's bound place when the debugger paused the stop's own breakpoint elsewhere than the place it reported for that breakpoint, for {@link ConfiguredBrowserRun.inspect} before {@link assertFrameAtBoundPosition} judges the frame.
   * Why it exists: for one generated location the debugger's place of a breakpoint and the paused frame can differ. VS Code can answer a call's breakpoint at its `(` while the frame maps to the callee, another column of the bound line. V8 moves a breakpoint forward in the generated code's order, which nested JSX does not keep, so the frame can also stand on an earlier line, between the declared line and the line the debugger reported. The pause is still the stop's own when the `stopped` event names its acknowledged breakpoint ({@link ownedHitOf}); without the attribution the stop keeps the reported place and the frame check refuses the pause.
   * @param stop - The paused stop, already bound.
   * @param frame - The debugger's top stack frame, if it reported one.
   * @throws The binding failure of {@link StopBinding.bindBoundPlace} when an earlier stop declared on another line of the file is bound at the frame's place.
   * @example
   * this.attributeFramePlace(stop, frame) // stop.bound 25:46 becomes 25:28 for a frame at 25:28 when hitBreakpointIds names the stop's breakpoint
   * this.attributeFramePlace(stop, frame) // stop.bound 22:24 becomes 18:5 for a stop declared at 17:3 and a frame at 18:5 when hitBreakpointIds names the stop's breakpoint
   */
  attributeFramePlace(
    stop: ModuleStop,
    frame: DebugProtocol.StackFrame | undefined,
  ): void {
    const bound = stop.bound
    // Only a server stop in its own file qualifies; a library stop already compares by line.
    if (stop.participant !== 'server' || stop.library || !bound) return
    const attribution = frameAttributionOf(stop, frame, bound)
    const owned = attribution && this.ownedHitOf(stop)
    // A frame no case attributes, a missing attribution, or ids that name another breakpoint keep the refusal.
    if (!attribution || !owned) return
    this.host.evidence.record(attribution.entry, {
      participant: stop.participant,
      path: stop.bundle.sourcePath,
      frame: attribution.place,
      bound,
      ...owned,
    })
    // The frame's place is recorded like any binding: an earlier stop declared on another line of the file must not hold it already.
    this.host.stopBinding.bindBoundPlace(stop, attribution.place)
  }

  /**
   * Reads the stop's own breakpoint among the ids the `stopped` event of its pause named, for {@link attributeFramePlace}: only a pause at the stop's own breakpoint may give the stop the frame's place.
   * @param stop - The paused stop.
   * @returns
   * - The ids the event named and the stop's acknowledged id, when the ids include it
   * - `undefined` when the stop's breakpoint has no acknowledged id in the selected session, or the event named another breakpoint or none
   * @example
   * this.ownedHitOf(stop) // { hitBreakpointIds: [12], ownedBreakpointId: 12 }
   */
  private ownedHitOf(
    stop: ModuleStop,
  ): { hitBreakpointIds: number[]; ownedBreakpointId: number } | undefined {
    const participant = this.host.participants[stop.participant]
    const ownedId =
      participant.selected &&
      stop.breakpoint?.acknowledgedId(participant.selected)
    const hitBreakpointIds = participant.hitBreakpointIds
    // Missing attribution, or ids that name another breakpoint, keep the refusal.
    if (ownedId === undefined || !hitBreakpointIds?.includes(ownedId))
      return undefined
    return {
      hitBreakpointIds: [...hitBreakpointIds],
      ownedBreakpointId: ownedId,
    }
  }
}
