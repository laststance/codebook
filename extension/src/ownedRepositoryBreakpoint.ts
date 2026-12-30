import { basename, resolve } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'
import { z } from 'zod'

import { ACTIVE_TIMEOUT_MS } from './constants'
import type {
  DebugSessionId,
  OneBasedColumn,
  OneBasedLine,
} from './domainTypes'
import { ownedBreakpointLedger } from './ownedBreakpointLedger'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import { WaitTimeoutError } from './runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from './runtimeSupport/utils/waitUntil'
import { boundElsewhereRefusalText } from './utils/boundElsewhereRefusalText'
import { canonicalFsPath } from './utils/canonicalFsPath'
import { completeBindingPlace } from './utils/completeBindingPlace'
import {
  verifiedLineSchema,
  verifiedPlaceSchema,
} from './utils/configuredBrowserRunHelpers'
import { isBreakpointPlaceTaken } from './utils/isBreakpointPlaceTaken'
import { isSameFileInAnyCase } from './utils/isSameFileInAnyCase'
import { StopNotPlacedError } from './utils/stopNotPlacedError'

export { verifiedLineSchema, verifiedPlaceSchema }

const requestSourceSchema = z.object({ source: z.object({ path: z.string() }) })
const requestSchema = requestSourceSchema.extend({
  sourceModified: z.boolean().optional(),
  breakpoints: z.array(
    z.object({
      line: z.number().int(),
      column: z.number().int().optional(),
      condition: z.string().optional(),
      hitCondition: z.string().optional(),
      logMessage: z.string().optional(),
    }),
  ),
})
const responseSchema = z.object({
  breakpoints: z.array(
    z.object({
      id: z.number().int().optional(),
      line: z.number().int().optional(),
      column: z.number().int().optional(),
    }),
  ),
})
const registrationResponseSchema = z.object({
  breakpoints: z.array(
    z.object({
      id: z.number().int().optional(),
      verified: z.boolean(),
      line: z.number().int().optional(),
      column: z.number().int().optional(),
      source: z.object({ path: z.string().optional() }).optional(),
      reason: z.enum(['pending', 'failed']).optional(),
    }),
  ),
})
/** One breakpoint of a setBreakpoints reply, as the adapter answers the registration of {@link OwnedRepositoryBreakpoint}. */
type RegistrationBinding = z.infer<
  typeof registrationResponseSchema
>['breakpoints'][number]
/**
 * The failure of a registration read whose owned breakpoint is gone from the editor (retired, or removed by the learner); it says nothing about the requested line.
 * {@link OwnedRepositoryBreakpoint.registration} throws it, so a caller tells it from an adapter's refusal by its type and not by its text: {@link ConfiguredBrowserRun} leaves the next step and the mapping hints out for it, because another line would not help.
 * @example
 * try {
 *   owned.registration(session)
 * } catch (error) {
 *   if (error instanceof OwnedBreakpointRemovedError) return 'removed' // String(error) === 'Error: Owned breakpoint was removed before registration'
 * }
 */
export class OwnedBreakpointRemovedError extends Error {
  constructor() {
    super('Owned breakpoint was removed before registration')
  }
}
/** Where an adapter verified a breakpoint: one-based line and column. */
type VerifiedPlace = { line: OneBasedLine; column: OneBasedColumn }
/**
 * The failure of a registration read after the adapter reported the acknowledged breakpoint verified at a place its owner refuses, in a DAP `breakpoint` event that followed the registration reply. The first reply refuses the same place, so the adapter's later news must not leave the earlier receipt standing.
 * {@link OwnedRepositoryBreakpoint.registration} throws it until a later event names an accepted place. It carries the place, so the caller words the refusal with its own rule: {@link ConfiguredBrowserRun} names the declared stop, the place and why the stop's rule refuses it.
 * @example
 * try {
 *   owned.registration(session)
 * } catch (error) {
 *   if (error instanceof OwnedBreakpointMovedError) error.place // => { line: 30, column: 1 }
 * }
 */
export class OwnedBreakpointMovedError extends Error {
  /**
   * @param requested - The position the owner requested the breakpoint at.
   * @param place - Where the adapter reported it verified.
   */
  constructor(
    requested: VerifiedPlace,
    readonly place: VerifiedPlace,
  ) {
    super(
      `Selected adapter moved the acknowledged breakpoint to ${place.line}:${place.column} (requested ${requested.line}:${requested.column}), a place its owner does not accept`,
    )
  }
}
/** The breakpoint of a DAP `breakpoint` event: the adapter's later news about a breakpoint it acknowledged, for example a pending one verified when its module loads. */
const breakpointEventSchema = z.object({
  reason: z.string().optional(),
  breakpoint: z.object({
    id: z.number().int(),
    verified: z.boolean(),
    line: z.number().int().optional(),
    column: z.number().int().optional(),
    source: z.object({ path: z.string().optional() }).optional(),
  }),
})
type RegistrationReceipt = {
  sessionId: DebugSessionId
  requestSequence: number
  breakpointId: number
  status: 'pending' | 'bound'
  /** Present only when the adapter verified the breakpoint on another line than requested, which the owner's rule accepted, and named its column. */
  movedTo?: VerifiedPlace
}
/** Where the adapter verified the owned breakpoint, kept beside the receipt so the run can compare a pause with it; absent while pending or when the reply named no whole position. */
/** Where the adapter verified a registration, and whether its latest news about the acknowledged breakpoint called it unverified since (a reloaded script), which {@link OwnedRepositoryBreakpoint.adapterVerifiedPlace} honours. */
type VerifiedRegistration = {
  verifiedAt?: VerifiedPlace
  /** The line of the adapter's latest verified report: a reply, news with a whole position, or news that named a line but no column (also one the owner refuses); read only by {@link OwnedRepositoryBreakpoint.boundPlace}, which a Bun run's late arming and its pause judgment use (an editor may drop the column). */
  verifiedLine?: number
  unverifiedByNews?: boolean
}

/** The latest registration request of one session: where this breakpoint stands in it, and what the adapter answered. */
type Registration = {
  requestSequence: number
  index: number
  count: number
  receipt?: RegistrationReceipt
  failure?: string
  /** Where the adapter's latest `breakpoint` event put the acknowledged breakpoint when the owner refuses that place; while it is set the receipt does not stand. Also where a refused registration reply verified the breakpoint, beside `failure`. */
  refusedAt?: VerifiedPlace
} & VerifiedRegistration

/** The removal of the breakpoint from the session it is acknowledged in, until that session's adapter confirms it. */
type Retirement = {
  sessionId: DebugSessionId
  ownedBreakpointId?: number
  requestSequence?: number
  confirmed: boolean
  failure?: string
} & VerifiedRegistration

/** The parsed body of a setBreakpoints reply; {@link OwnedRepositoryBreakpoint} reads its own entry at the index of its request. */
type RegistrationReply = ReturnType<typeof registrationResponseSchema.safeParse>

/**
 * Words what a reply answered for the owned breakpoint, for the refusal of {@link OwnedRepositoryBreakpoint}'s registration.
 * @param binding - The entry at the owned breakpoint's index; `undefined` when the reply held none there.
 * @returns The answered position and whether it was verified.
 * @example answeredPositionText({ id: 8, verified: true, line: 26 }) // => 'answered 26:no column verified'
 */
function answeredPositionText(
  binding: RegistrationBinding | undefined,
): string {
  if (!binding) return 'no answer for this breakpoint'
  return `answered ${binding.line ?? 'no line'}:${binding.column ?? 'no column'} ${binding.verified ? 'verified' : 'unverified'}`
}

/**
 * Lists every field a reply gave the owned breakpoint, for the diagnosis part of a refused registration.
 * @param binding - The entry at the owned breakpoint's index; `undefined` when the reply held none there.
 * @param path - The source file the breakpoint was requested in.
 * @returns The fields, each `null` when the reply did not name it.
 * @example answeredFieldsOf(undefined, '/repo/actions.ts').selectedId // => null
 */
function answeredFieldsOf(
  binding: RegistrationBinding | undefined,
  path: string,
) {
  const answeredPath = binding?.source?.path
  return {
    selectedId: binding?.id ?? null,
    selectedVerified: binding?.verified ?? null,
    selectedReason: binding?.reason ?? null,
    selectedLine: binding?.line ?? null,
    selectedColumn: binding?.column ?? null,
    selectedSourceMatches: answeredPath
      ? isSameFileInAnyCase(resolve(answeredPath), resolve(path))
      : null,
  }
}

/**
 * Reads the place a binding is verified at; called by {@link OwnedRepositoryBreakpoint.verifiedPlaces} before it compares that place with the requested line.
 * @param binding - The owned breakpoint's parsed entry of a setBreakpoints reply or `breakpoint` event.
 * @returns The line and column of a verified binding that names both; `undefined` for a pending binding and for one without a whole position.
 * @example
 * wholeVerifiedPosition({ verified: true, line: 35, column: 5 }) // => { line: 35, column: 5 }
 * wholeVerifiedPosition({ verified: true, line: 35 })            // => undefined
 */
function wholeVerifiedPosition(binding: {
  verified: boolean
  line?: OneBasedLine
  column?: OneBasedColumn
}): VerifiedPlace | undefined {
  if (
    !binding.verified ||
    binding.line === undefined ||
    binding.column === undefined
  )
    return undefined
  return { line: binding.line, column: binding.column }
}

/**
 * Words what a retirement that timed out last found, for the failure {@link OwnedRepositoryBreakpoint.retire} throws: whether the adapter of the stop's session got the removal and answered it, whether the editor still lists the breakpoint, and whether it still reports the adapter's breakpoint (Cycle 0136, E-F2: a run in Cursor timed out here while the page's debugger was busy with React's copies of a server component).
 * @param retirement - The retirement's state: the removal request's sequence once the adapter got it, and whether its reply confirmed the removal.
 * @param isStillListed - Whether the editor's breakpoint list still held the breakpoint at the last look.
 * @param isStillReported - Whether the editor still reported the adapter's breakpoint for the session at the last look; `undefined` when the wait never got that far.
 * @returns The state in words, for the failure's parentheses.
 * @example
 * retirementWaitState({ requestSequence: 12, confirmed: false }, false, undefined) // => 'the adapter had not answered the removal request; the editor no longer listed the breakpoint; its adapter breakpoint was not read'
 */
function retirementWaitState(
  retirement: { requestSequence?: number; confirmed: boolean },
  isStillListed: boolean,
  isStillReported: boolean | undefined,
): string {
  const reply =
    retirement.requestSequence === undefined
      ? 'the removal request had not reached the adapter'
      : retirement.confirmed
        ? 'the adapter confirmed the removal'
        : 'the adapter had not answered the removal request'
  const listed = isStillListed
    ? 'the editor still listed the breakpoint'
    : 'the editor no longer listed the breakpoint'
  // The adapter's breakpoint is read only once the reply confirmed the removal and the editor dropped it.
  const reported =
    isStillReported === undefined
      ? 'its adapter breakpoint was not read'
      : isStillReported
        ? 'the editor still reported its adapter breakpoint'
        : 'its adapter breakpoint was gone'
  return `${reply}; ${listed}; ${reported}`
}

/** Removes only one installed breakpoint and requires its selected adapter's replacement ACK before continuation. @example await owned.retire(selected, signal) */
export class OwnedRepositoryBreakpoint {
  readonly breakpoint: vscode.SourceBreakpoint
  private readonly registrations = new Map<DebugSessionId, Registration>()
  /** Every id each session's adapter gave this breakpoint in a registration reply that identified it, whether its owner accepted the place or refused it, kept across later registrations until the breakpoint is removed or retired; read by {@link wasAnsweredWith} and {@link answeredIds}. An adapter that numbers its breakpoints upward (js-debug) never gives another breakpoint an id kept here. */
  private readonly answeredIdsBySession = new Map<DebugSessionId, Set<number>>()
  /** Where this breakpoint stands in each registration request a session's adapter has not answered yet, by session id and request sequence ({@link keepRequestedPosition}): the answer to an earlier request can arrive after the editor sent a later one for the same file, and it is read at the index and count of its own request ({@link rememberEarlierAnswer}). Forgotten with the answer, and by the removal or retirement. */
  private readonly requestedPositions = new Map<
    DebugSessionId,
    Map<number, { index: number; count: number }>
  >()
  /** `ownedBreakpointId` is the adapter id acknowledged for this breakpoint; with it, a learner breakpoint left on the same line is told apart from the owned one. */
  private retirement?: Retirement
  retired = false
  /** Whether a breakpoint of the learner stood at this position before: the editor keeps one of the two, so the adapter may never answer for this one. */
  private readonly isPlaceTaken: boolean
  /**
   * Adds the owned breakpoint to the editor at the requested position: the place its owner asks the debugger for. A Node test run requests the position its stop was declared at; a configured run requests the declared position, or the first mapped position after a declared line without one ({@link resolveArmedPlace}).
   * @param path - Absolute path of the source file the stop belongs to.
   * @param line - One-based requested line.
   * @param column - One-based requested column.
   * @param acceptsOtherLine - Tells whether a line other than the requested one may be this breakpoint's verified place. A configured run passes its binding rule ({@link createBindingLineRule}), which accepts the lines from the declared to the requested one and a later line no mapped line separates from the requested one; a server or script run its own ({@link createStatementLineRule}), which accepts a later line of the same statement and asks for the column, when one is known. Without it, a verified reply on another line is refused. Every caller commits its stop at the position the debugger bound, so any column of the requested line is accepted.
   * @example
   * new OwnedRepositoryBreakpoint('/repo/actions.ts', 20, 5)
   * new OwnedRepositoryBreakpoint('/repo/theme.ts', 1, 14)
   * new OwnedRepositoryBreakpoint('/repo/actions.ts', 33, 5, (line) => line === 35)
   */
  constructor(
    readonly path: string,
    readonly line: OneBasedLine,
    readonly column: OneBasedColumn,
    private readonly acceptsOtherLine?: (
      line: OneBasedLine,
      column?: OneBasedColumn,
    ) => boolean,
  ) {
    this.breakpoint = new vscode.SourceBreakpoint(
      new vscode.Location(
        vscode.Uri.file(path),
        new vscode.Position(line - 1, column - 1),
      ),
    )
    this.isPlaceTaken = isBreakpointPlaceTaken(
      this.breakpoint,
      vscode.debug.breakpoints.filter(
        (standing) => !ownedBreakpointLedger.holds(standing),
      ),
    )
    ownedBreakpointLedger.remember([this.breakpoint])
    vscode.debug.addBreakpoints([this.breakpoint])
  }

  /** Tracks exact-source registration or removal requests; the native tracker calls this before adapter dispatch. @example owned.onRequest(session, request) */
  onRequest(
    session: vscode.DebugSession,
    request: DebugProtocol.Request,
  ): void {
    const retirement = this.retirement
    if (request.command !== 'setBreakpoints') return
    const source = requestSourceSchema.safeParse(request.arguments)
    if (source.success && !this.isOwnedPath(source.data.source.path)) return
    const parsed = requestSchema.safeParse(request.arguments)
    if (!parsed.success) {
      // An unparseable replacement cannot leave the preceding registration authoritative.
      if (retirement?.sessionId === session.id)
        retirement.failure =
          'Malformed breakpoint replacement during retirement'
      else
        this.registrations.set(session.id, {
          requestSequence: request.seq,
          index: -1,
          count: 0,
          failure: 'Malformed breakpoint registration replacement',
        })
      return
    }
    if (!retirement) {
      const matches = this.requestedIndexes(parsed.data.breakpoints)
      const position = parsed.data.breakpoints[matches[0] ?? -1]
      // A later replacement immediately revokes a prior ACK, including when it removes this position.
      const registration = {
        requestSequence: request.seq,
        index: matches[0] ?? -1,
        count: parsed.data.breakpoints.length,
        failure:
          matches.length !== 1
            ? 'Selected breakpoint registration is absent or ambiguous'
            : parsed.data.sourceModified ||
                position?.condition !== undefined ||
                position?.hitCondition !== undefined ||
                position?.logMessage !== undefined
              ? 'Selected breakpoint registration changed source or pause behavior'
              : undefined,
      }
      this.registrations.set(session.id, registration)
      this.keepRequestedPosition(session.id, registration)
      return
    }
    if (session.id !== retirement.sessionId) return
    // Without the owned id, a same-position learner breakpoint is indistinguishable from the owned one, and it cannot be disabled for this run. A breakpoint the adapter never acknowledged has no verified place either, so only the requested position is compared.
    if (
      retirement.ownedBreakpointId === undefined &&
      parsed.data.breakpoints.some((position) => this.isOwnedPosition(position))
    ) {
      retirement.failure =
        'A breakpoint still targets the selected position; owned removal cannot retire learner breakpoints.'
      return
    }
    retirement.requestSequence = request.seq
    retirement.confirmed = false
  }

  /**
   * Finds this breakpoint among the positions of an editor's request; called by {@link onRequest}.
   *
   * An editor sends a breakpoint at character 0 without a column, so a position that names none is column 1. As it opens the file for the first time, VS Code can write a column into such a breakpoint, the one of the line's first character, and ask for it there: it is still this one while the editor lists no other breakpoint on the line.
   * @param positions - The breakpoints that the request names for this source.
   * @returns The indexes of the positions that can be this breakpoint; one when it was found.
   * @example this.requestedIndexes([{ line: 20, column: 3 }]) // => [0] for an owner requested on the whole line 20
   */
  private requestedIndexes(
    positions: readonly { line: OneBasedLine; column?: OneBasedColumn }[],
  ): number[] {
    const onLine = positions.flatMap(({ line, column }, index) =>
      line === this.line ? [{ index, column: column ?? 1 }] : [],
    )
    const exact = onLine.filter(({ column }) => column === this.column)
    const canHaveAnotherColumn =
      exact.length === 0 && this.column === 1 && this.isAloneOnLine()
    return (canHaveAnotherColumn ? onLine : exact).map(({ index }) => index)
  }

  /** Whether the editor lists this breakpoint, enabled, and no other one on its line. @example this.isAloneOnLine() // => false beside a breakpoint of the learner's at another column */
  private isAloneOnLine(): boolean {
    const onLine = vscode.debug.breakpoints.filter(
      (breakpoint) =>
        breakpoint instanceof vscode.SourceBreakpoint &&
        breakpoint.location.range.start.line === this.line - 1 &&
        isSameFileInAnyCase(breakpoint.location.uri.fsPath, this.path),
    )
    return (
      onLine.length === 1 &&
      onLine[0]?.id === this.breakpoint.id &&
      this.isEnabledInEditor()
    )
  }

  /**
   * Tells whether an adapter reply names a position this owner accepts; called by {@link answerRegistration} for the owned breakpoint's entry.
   * A reply may leave a position out while it is pending; a verified one must name the requested line, at any column, because the stop is committed at the position the debugger bound. A verified reply on a line the owner's rule accepts is taken too.
   * @param binding - The owned breakpoint's entry of the setBreakpoints reply.
   * @returns `false` when the reply names another line that the owner's rule does not accept.
   * @example
   * this.acknowledgesPosition({ verified: true, line: 20, column: 12 }) // => true for an owner requested at 20:5
   */
  private acknowledgesPosition(binding: {
    verified: boolean
    line?: OneBasedLine
    column?: OneBasedColumn
  }): boolean {
    const names = (requested: number, replied?: number): boolean =>
      binding.verified
        ? replied === requested
        : (replied ?? requested) === requested
    // The adapter chooses the column, and may have moved the breakpoint to a line the owner's rule accepts.
    return names(this.line, binding.line) || this.isOnAcceptedOtherLine(binding)
  }

  /** Tells {@link acknowledgesPosition} whether a verified reply names another line that the owner's rule accepts; a pending reply never does. @example this.isOnAcceptedOtherLine({ verified: true, line: 35 }) // true for an owner whose rule accepts line 35 */
  private isOnAcceptedOtherLine(binding: {
    verified: boolean
    line?: OneBasedLine
    column?: OneBasedColumn
  }): boolean {
    return (
      binding.verified &&
      binding.line !== undefined &&
      Boolean(this.acceptsOtherLine?.(binding.line, binding.column))
    )
  }

  /**
   * Gives {@link answerRegistration} and {@link onEvent} the places an acknowledged binding names: where it is verified, and the receipt's `movedTo` entry, whose key is absent unless the breakpoint moved so every other receipt keeps its shape.
   * @param binding - The owned breakpoint's parsed entry of a setBreakpoints reply or `breakpoint` event that {@link acknowledgesPosition} accepted.
   * @returns `verifiedAt` for a verified binding that names its whole position, and `movedTo` when that is another line than requested.
   * @example
   * this.verifiedPlaces({ verified: true, line: 35, column: 5 }) // => { verifiedAt: { line: 35, column: 5 }, movedTo: { line: 35, column: 5 } } for an owner requested at 33:5
   * this.verifiedPlaces({ verified: false }) // => {}
   */
  private verifiedPlaces(binding: {
    verified: boolean
    line?: OneBasedLine
    column?: OneBasedColumn
  }): VerifiedRegistration & { movedTo?: VerifiedPlace } {
    const verifiedAt = wholeVerifiedPosition(binding)
    if (!verifiedAt) return {}
    return verifiedAt.line === this.line
      ? { verifiedAt }
      : { verifiedAt, movedTo: verifiedAt }
  }

  /**
   * Tells whether a breakpoint position of a request or reply may be the owned one, for the two retirement checks: {@link onRequest}, when the adapter never acknowledged the owned breakpoint, and {@link mayHoldOwnedBreakpoint}, when the adapter's reply does not identify every breakpoint.
   * @param position - One breakpoint of the editor's replacement request or of the adapter's reply; a position without a column matches any column of its line.
   * @param verifiedAt - Where the adapter verified the owned breakpoint, which also counts as its place; left out by {@link onRequest}, whose owner was never acknowledged and so was verified nowhere.
   * @returns `true` for the requested position and for the verified place.
   * @example
   * this.isOwnedPosition({ line: 20, column: 5 }) // true for an owner requested at 20:5
   * this.isOwnedPosition({ line: 35 }, { line: 35, column: 5 }) // true
   */
  private isOwnedPosition(
    position: { line?: OneBasedLine; column?: OneBasedColumn },
    verifiedAt?: VerifiedPlace,
  ): boolean {
    return [{ line: this.line, column: this.column }, verifiedAt].some(
      (place) =>
        place !== undefined &&
        position.line === place.line &&
        (position.column === undefined || position.column === place.column),
    )
  }

  /** Accepts only a successful matching setBreakpoints response on the requested line, or on another line the owner's rule accepts, at whichever column the adapter bound; a retirement response must exclude the owned stop. @example owned.onResponse(session, response) */
  onResponse(
    session: vscode.DebugSession,
    response: DebugProtocol.Response,
  ): void {
    if (response.command !== 'setBreakpoints') return
    const registration = this.registrations.get(session.id)
    // The answer to an earlier request of this file, read after the editor sent a later one, still names the adapter's id of this breakpoint (Cycle 0136 review).
    this.rememberEarlierAnswer(
      session.id,
      response,
      registration?.requestSequence,
    )
    if (this.retirement) {
      this.answerRetirement(this.retirement, session, response)
      return
    }
    if (registration?.requestSequence === response.request_seq)
      this.answerRegistration(registration, session, response)
  }

  /**
   * Takes the adapter's answer to the latest registration request: a receipt when it acknowledges this breakpoint at a place the owner accepts, else the refusal {@link registration} throws.
   * Called by {@link onResponse}; a request that was already refused when it was sent stays refused.
   * @param registration - The session's latest registration, whose request this answers.
   * @param session - The session whose adapter answered.
   * @param response - The adapter's answer.
   * @example this.answerRegistration(registration, session, response) // registration.receipt?.status === 'bound'
   */
  private answerRegistration(
    registration: Registration,
    session: vscode.DebugSession,
    response: DebugProtocol.Response,
  ): void {
    if (registration.failure) return
    const reply = registrationResponseSchema.safeParse(response.body)
    const breakpoints = reply.success ? reply.data.breakpoints : []
    // DAP preserves request order; never select an arbitrary matching line from a truncated/reordered response.
    const binding = breakpoints[registration.index]
    const isIdentifiedAnswer =
      response.success &&
      reply.success &&
      breakpoints.length === registration.count &&
      this.isIdentifiedBinding(binding, breakpoints)
    // The entry names the adapter's id of this breakpoint wherever the adapter bound it: a pause that names that id hit this breakpoint, also where its owner refuses the place (F2).
    if (isIdentifiedAnswer) this.rememberAnsweredId(session.id, binding.id)
    const isOwnAnswer = isIdentifiedAnswer && this.isInOwnedSource(binding)
    if (!isOwnAnswer || !this.acknowledgesPosition(binding)) {
      registration.failure = this.registrationRefusalText(
        registration,
        response,
        reply,
      )
      registration.refusedAt = this.refusedReplyPlace(binding, isOwnAnswer)
      return
    }
    const { verifiedAt, ...moved } = this.verifiedPlaces(binding)
    registration.verifiedAt = verifiedAt
    // A verified reply without a column still says on which line the breakpoint stands.
    registration.verifiedLine = binding.verified ? binding.line : undefined
    registration.receipt = {
      sessionId: session.id,
      requestSequence: response.request_seq,
      breakpointId: binding.id,
      status: binding.verified ? 'bound' : 'pending',
      ...moved,
    }
  }

  /**
   * Words why an answer does not acknowledge the registration: the readable positions come first, and the JSON keeps every field of the reply for diagnosis. Called by {@link answerRegistration}.
   * @param registration - The registration the answer refuses.
   * @param response - The adapter's answer.
   * @param reply - Its parsed body.
   * @returns The refusal.
   * @example this.registrationRefusalText(registration, response, reply) // => 'Selected adapter did not acknowledge the breakpoint registration (requested 20:5, answered 26:5 verified): {…}'
   */
  private registrationRefusalText(
    registration: Registration,
    response: DebugProtocol.Response,
    reply: RegistrationReply,
  ): string {
    const breakpoints = reply.success ? reply.data.breakpoints : undefined
    const binding = breakpoints?.[registration.index]
    const taken = this.isPlaceTaken
      ? `Another breakpoint already stands at ${basename(this.path)}:${this.line}:${this.column}, and the editor keeps one breakpoint for each position. Ask the learner to remove it in the Breakpoints view, then start again. `
      : ''
    return `${taken}Selected adapter did not acknowledge the breakpoint registration (requested ${this.line}:${this.column}, ${answeredPositionText(binding)}): ${JSON.stringify(
      {
        responseSuccess: response.success,
        responseCount: breakpoints?.length ?? null,
        expectedCount: registration.count,
        expectedLine: this.line,
        expectedColumn: this.column,
        ...answeredFieldsOf(binding, this.path),
      },
    )}`
  }

  /**
   * Takes the adapter's answer to the request that removed this breakpoint: the removal is confirmed once the answer holds the breakpoint no more. Called by {@link onResponse} while a retirement is under way; an answer of another session or to another request says nothing about it.
   * @param retirement - The retirement under way.
   * @param session - The session whose adapter answered.
   * @param response - The adapter's answer.
   * @example this.answerRetirement(retirement, session, response) // retirement.confirmed === true
   */
  private answerRetirement(
    retirement: Retirement,
    session: vscode.DebugSession,
    response: DebugProtocol.Response,
  ): void {
    if (
      session.id !== retirement.sessionId ||
      response.request_seq !== retirement.requestSequence
    )
      return
    if (
      !response.success ||
      this.mayHoldOwnedBreakpoint(response.body, retirement)
    ) {
      retirement.failure =
        'Selected adapter did not confirm retirement of the owned breakpoint.'
      return
    }
    retirement.confirmed = true
  }

  /**
   * Tells {@link answerRetirement} whether the owned breakpoint may still stand among the breakpoints an answer lists.
   * With every remaining breakpoint identified, only the owned id counts; otherwise any breakpoint left on the owned position might be it.
   * @param body - The answer's body; one that cannot be read may hold it.
   * @param retirement - The retirement, for the owned id and the place the breakpoint was verified at.
   * @example this.mayHoldOwnedBreakpoint({ breakpoints: [{ id: 4 }] }, { ownedBreakpointId: 7, … }) // => false
   */
  private mayHoldOwnedBreakpoint(
    body: unknown,
    { ownedBreakpointId, verifiedAt }: Retirement,
  ): boolean {
    const parsed = responseSchema.safeParse(body)
    if (!parsed.success) return true
    const { breakpoints } = parsed.data
    if (
      ownedBreakpointId !== undefined &&
      breakpoints.every((position) => position.id !== undefined)
    )
      return breakpoints.some((position) => position.id === ownedBreakpointId)
    return breakpoints.some((position) =>
      this.isOwnedPosition(position, verifiedAt),
    )
  }

  /**
   * Tells {@link answerRegistration} whether the reply's entry for the owned breakpoint identifies one breakpoint the adapter did not fail: the part of an acknowledgement that does not depend on where the breakpoint was bound.
   * @param binding - The entry at the owned breakpoint's index of the reply; `undefined` when the reply holds none there.
   * @param breakpoints - Every entry of the reply.
   * @returns `true` for an entry with an id that no other entry of the reply carries and whose reason is not `failed`; `false` otherwise.
   * @example
   * this.isIdentifiedBinding({ id: 8, verified: true, line: 20, column: 5 }, breakpoints) // => true when no other entry has id 8
   */
  private isIdentifiedBinding(
    binding: RegistrationBinding | undefined,
    breakpoints: RegistrationBinding[],
  ): binding is RegistrationBinding & { id: number } {
    if (binding?.id === undefined || binding.reason === 'failed') return false
    return (
      breakpoints.filter((candidate) => candidate.id === binding.id).length ===
      1
    )
  }

  /**
   * Tells {@link onRequest} and {@link answerRegistration} whether a path the editor or the adapter names is the owned file.
   * The editor keeps one source for all spellings of a file on a file system without letter case and sends the one the adapter announced last, which need not be the one the breakpoint was added under.
   * @param path - The named path.
   * @returns `true` for the owned path, and for the same file written in another letter case.
   * @example this.isOwnedPath('/repo/src/App.tsx') // => true for a breakpoint in /repo/src/app.tsx where both lead to one file
   */
  private isOwnedPath(path: string): boolean {
    return isSameFileInAnyCase(resolve(path), resolve(this.path))
  }

  /** Tells {@link answerRegistration} whether the reply's entry lies in the owned source; an entry that names no source is taken as the owned one's. @example this.isInOwnedSource({ verified: true, source: { path: '/other/file.ts' } }) // => false */
  private isInOwnedSource(binding: RegistrationBinding): boolean {
    return !(binding.source?.path && !this.isOwnedPath(binding.source.path))
  }

  /**
   * Gives {@link answerRegistration} the place a refused registration reply verified the owned breakpoint at, so the owner can read it with {@link refusedPlace} instead of taking it from the refusal's text.
   * A place is kept only for a reply that was refused for its place alone: a reply that failed, is incomplete, does not identify the breakpoint or names another source says nothing its owner could request again from.
   * @param binding - The owned breakpoint's entry of the refused reply; `undefined` when the reply held none.
   * @param isOwnAnswer - Whether the reply acknowledged the breakpoint in every respect but its place.
   * @returns The verified line and column of a reply refused only because this owner does not accept that place ({@link acknowledgesPosition}); `undefined` for a reply refused for another reason, and for an entry that is unverified or names no whole position.
   * @example
   * this.refusedReplyPlace({ id: 8, verified: true, line: 26, column: 5 }, true) // => { line: 26, column: 5 } for an owner requested at 22:40 whose rule refuses line 26
   */
  private refusedReplyPlace(
    binding: RegistrationBinding | undefined,
    isOwnAnswer: boolean,
  ): VerifiedPlace | undefined {
    if (!isOwnAnswer || !binding) return undefined
    return wholeVerifiedPosition(binding)
  }

  /**
   * Reads where the adapter verified this breakpoint when its owner refuses that place, in the registration reply or in a later `breakpoint` event, so the owner can answer the refusal by requesting the breakpoint elsewhere; {@link ConfiguredBrowserRun} asks it when the registration of a stop it is arming was refused.
   * Like {@link movedTo} it never throws.
   * @param session - The debug session whose adapter answered the registration; its id is enough.
   * @returns The refused line and column, or `undefined` when the session has no registration, the registration stands, or it was refused for another reason than its place (a failed or incomplete reply, an unidentified breakpoint, another source).
   * @example
   * owned.refusedPlace(session) // => { line: 26, column: 5 }
   */
  refusedPlace({ id }: { id: DebugSessionId }): VerifiedPlace | undefined {
    return this.registrations.get(id)?.refusedAt
  }

  /**
   * Reads the id a session's adapter gave the owned breakpoint in the registration it acknowledged at a place the owner accepts, for {@link ConfiguredBrowserRun}'s judgement of a pause in the session the stop runs in.
   * A pause in another session (the page, to which the editor sends a server stop's breakpoint too) is placed by {@link wasAnsweredWith}, which also knows the ids of answers whose place the owner refused.
   * Like {@link movedTo} it never throws.
   * @param session - The debug session whose adapter acknowledged the breakpoint.
   * @returns The adapter's id of the owned breakpoint, or `undefined` while that session's latest registration is unanswered or was refused.
   * @example
   * owned.acknowledgedId(serverSession) // => 12
   */
  acknowledgedId(session: vscode.DebugSession): number | undefined {
    return this.registrations.get(session.id)?.receipt?.breakpointId
  }

  /**
   * Says whether a session's adapter named this breakpoint by an id in a registration reply that identified it, whether its owner accepted the place or refused it, also before a later registration and in the answer to an earlier request read after a later one ({@link rememberEarlierAnswer}); the removal or retirement forgets the ids, as it forgets the registrations (a page pause at the same place may then be another owner's stop, D19).
   * Why it exists: the page binds a server stop's breakpoint in React's copy of the module at a place the server stop's owner refuses, and still pauses there under that id; a `stopped` that names it hit this breakpoint, so {@link ConfiguredBrowserRun} resumes it as the stop's copy instead of ending the run as an unowned page stop.
   * Like {@link movedTo} it never throws.
   * @param session - The session whose adapter sent the pause.
   * @param id - An id the pause names.
   * @returns `true` when that session's adapter answered a registration of this breakpoint with this id; `false` otherwise, also for a reply that did not identify the breakpoint.
   * @example
   * owned.wasAnsweredWith(pageSession, 9) // => true after the page answered the registration with id 9 at a place the owner refused
   */
  wasAnsweredWith(session: vscode.DebugSession, id: number): boolean {
    return this.answeredIdsBySession.get(session.id)?.has(id) ?? false
  }

  /**
   * Lists every id each session's adapter gave this breakpoint ({@link wasAnsweredWith}), for {@link ConfiguredBrowserRun} just before it retires a provisional breakpoint: retiring forgets the breakpoint's registrations and ids, while a page that keeps hitting it in its copies of server components still names an old id (Cycle 0095, C95-N1).
   * Like {@link movedTo} it never throws.
   * @returns A copy of the ids per session id; empty when no session answered a registration that identified the breakpoint.
   * @example
   * owned.answeredIds() // => Map { 'server-session' => Set { 7 }, 'page-session' => Set { 101, 104 } }
   */
  answeredIds(): ReadonlyMap<string, ReadonlySet<number>> {
    // A copy: the caller keeps it past the retirement that empties the breakpoint's own sets.
    return new Map(
      [...this.answeredIdsBySession].map(([sessionId, ids]) => [
        sessionId,
        new Set(ids),
      ]),
    )
  }

  /** Keeps an id a session's adapter gave this breakpoint, for {@link answerRegistration}. @example this.rememberAnsweredId('page-session', 9) */
  private rememberAnsweredId(sessionId: DebugSessionId, id: number): void {
    const ids = this.answeredIdsBySession.get(sessionId) ?? new Set<number>()
    ids.add(id)
    this.answeredIdsBySession.set(sessionId, ids)
  }

  /**
   * Keeps where this breakpoint stands in a registration request until the session's adapter answers it, so that an answer read after the editor sent a later request for the same file still gives the adapter's id of this breakpoint ({@link rememberEarlierAnswer}).
   * Called by {@link onRequest} for every registration request it reads; a request that does not name this breakpoint exactly once, or changes its source or pause behavior, is not kept, since its answer cannot name this breakpoint.
   * @param sessionId - The session the request was sent to.
   * @param registration - The registration the request starts: its sequence, this breakpoint's index in it, its breakpoint count, and why it cannot be acknowledged, if it cannot.
   * @example this.keepRequestedPosition('page-session', { requestSequence: 41, index: 1, count: 2, failure: undefined })
   */
  private keepRequestedPosition(
    sessionId: DebugSessionId,
    registration: {
      requestSequence: number
      index: number
      count: number
      failure?: string
    },
  ): void {
    if (registration.failure !== undefined) return
    const positions =
      this.requestedPositions.get(sessionId) ??
      new Map<number, { index: number; count: number }>()
    positions.set(registration.requestSequence, {
      index: registration.index,
      count: registration.count,
    })
    this.requestedPositions.set(sessionId, positions)
  }

  /**
   * Keeps the adapter's id of this breakpoint from the answer to an earlier registration request that arrives after the editor sent a later one for the same file, reading it at this breakpoint's index and the count of that earlier request ({@link keepRequestedPosition}); the latest registration's receipt, failure and wait stay as they are.
   * Why it exists: the editor sends every change of a file's breakpoints as a new request, and the page's adapter can answer the earlier one only after the later one was sent; the page then pauses under the id of that earlier answer, which names this breakpoint, and without it a page pause at a server stop's breakpoint ends the run as an unowned page stop (Cycle 0136 review of F2's id rule).
   * Called by {@link onResponse} for every `setBreakpoints` answer; it forgets the kept position of each answered request.
   * @param sessionId - The session that answered.
   * @param response - The adapter's answer.
   * @param latestSequence - The sequence of the session's latest registration request, whose answer {@link onResponse} reads itself; `undefined` when the session has none.
   * @example this.rememberEarlierAnswer('page-session', answerToRequest41, 43) // its breakpoint at this breakpoint's index in request 41 has id 8: 8 is kept
   */
  private rememberEarlierAnswer(
    sessionId: DebugSessionId,
    response: DebugProtocol.Response,
    latestSequence: number | undefined,
  ): void {
    const positions = this.requestedPositions.get(sessionId)
    const requested = positions?.get(response.request_seq)
    positions?.delete(response.request_seq)
    // The latest request's answer is read by onResponse itself; the removal and the retirement forget every kept position, so a removed breakpoint gains no id (D19).
    if (!requested || response.request_seq === latestSequence) return
    const parsed = registrationResponseSchema.safeParse(response.body)
    // As for the latest answer, a reply identifies this breakpoint only when it answers every requested breakpoint in order.
    if (
      !response.success ||
      !parsed.success ||
      parsed.data.breakpoints.length !== requested.count
    )
      return
    const binding = parsed.data.breakpoints[requested.index]
    if (this.isIdentifiedBinding(binding, parsed.data.breakpoints))
      this.rememberAnsweredId(sessionId, binding.id)
  }

  /**
   * Describes this breakpoint's latest registration in every session the editor sent it to, for the journal of a page pause no rule owns ({@link ConfiguredBrowserRun}): which session acknowledged it under which id, which still awaits its answer and which was refused, with every id each session answered ({@link wasAnsweredWith}) (Cycle 0136, E-F2).
   * Like {@link movedTo} it never throws.
   * @returns One entry per session, in the order the sessions first received a registration; empty when no session has.
   * @example
   * owned.registrationStates() // => [{ sessionId: 'server', state: 'acknowledged', breakpointId: 9, answeredIds: [9] }, { sessionId: 'page', state: 'refused', answeredIds: [9] }]
   */
  registrationStates(): {
    sessionId: DebugSessionId
    state: 'acknowledged' | 'awaiting' | 'refused'
    breakpointId?: number
    answeredIds: number[]
  }[] {
    return [...this.registrations].map(([sessionId, registration]) => {
      const answeredIds = [...(this.answeredIdsBySession.get(sessionId) ?? [])]
      return registration.receipt
        ? {
            sessionId,
            state: 'acknowledged',
            breakpointId: registration.receipt.breakpointId,
            answeredIds,
          }
        : {
            sessionId,
            state: registration.failure ? 'refused' : 'awaiting',
            answeredIds,
          }
    })
  }

  /**
   * Says whether a session's adapter has yet to answer this breakpoint's latest registration, for {@link ConfiguredBrowserRun}: the editor sends a server stop's breakpoint to the browser session too, and the page can pause at it (in React's copy of the module) before the adapter's reply names its id there, so the run holds the judgment of such a pause until that reply arrives (Cycle 0136, F2).
   * Like {@link movedTo} it never throws.
   * @param session - The debug session the editor sent the registration to.
   * @returns `true` while the session's latest registration request has neither a receipt nor a refusal and the breakpoint is neither retired nor being retired; `false` otherwise, also for a session that never received one.
   * @example
   * owned.awaitsAnswer(browserSession) // => true between the editor's setBreakpoints and the adapter's reply
   */
  awaitsAnswer(session: vscode.DebugSession): boolean {
    const registration = this.registrations.get(session.id)
    // A retired breakpoint is not registered again, so its last request is answered by nobody the run waits for.
    return (
      registration !== undefined &&
      registration.receipt === undefined &&
      registration.failure === undefined &&
      this.retirement === undefined &&
      !this.retired
    )
  }

  /**
   * Reads current ACK authority synchronously at the final input boundary; {@link registered} also polls it during setup.
   * @param session - The debug session whose adapter acknowledges the breakpoint.
   * @returns A copy of the adapter's current receipt, or `undefined` while the latest registration request is unanswered.
   * @throws An {@link OwnedBreakpointRemovedError} when the owned breakpoint is retired or gone from the editor, a plain error with the adapter's refusal when the registration failed, and an {@link OwnedBreakpointMovedError} while the adapter's latest news has the breakpoint at a place the owner refuses.
   * @example
   * owned.registration(session)?.status // 'pending'
   */
  registration(session: vscode.DebugSession): RegistrationReceipt | undefined {
    if (this.isRetiredOrRemoved()) throw new OwnedBreakpointRemovedError()
    const registration = this.registrations.get(session.id)
    if (!registration) return undefined
    this.assertNotRefused(registration)
    return registration.receipt && { ...registration.receipt }
  }

  /**
   * Says whether the owned breakpoint can no longer be acknowledged at all, so {@link registration} fails with that reason before it reads any receipt.
   * @returns `true` while a retirement is under way, after it, and when the breakpoint is gone from the editor's list (the learner removed it); `false` while the editor still holds it.
   * @example
   * if (this.isRetiredOrRemoved()) throw new OwnedBreakpointRemovedError()
   */
  private isRetiredOrRemoved(): boolean {
    return (
      Boolean(this.retirement) ||
      this.retired ||
      !vscode.debug.breakpoints.some(
        (breakpoint) => breakpoint.id === this.breakpoint.id,
      )
    )
  }

  /**
   * Says whether the editor still lists the owned breakpoint as enabled, for {@link boundPlace}: a disabled breakpoint sends no stop even while the adapter's registration is cached.
   * @returns `false` when the editor's copy of the owned breakpoint is disabled; `true` otherwise (removal is {@link isRetiredOrRemoved}'s question).
   * @example
   * if (!this.isEnabledInEditor()) return undefined
   */
  private isEnabledInEditor(): boolean {
    return vscode.debug.breakpoints.some(
      (breakpoint) =>
        breakpoint.id === this.breakpoint.id && breakpoint.enabled !== false,
    )
  }

  /**
   * Fails a registration read whose adapter refused the request or moved the breakpoint to a place the owner refuses; called by {@link registration} for the session's current registration, after the removal check and before the receipt is copied.
   * @param registration - The session's current registration: the adapter's refusal text, and the refused place of its latest news.
   * @throws A plain error with the adapter's refusal when the registration failed, otherwise an {@link OwnedBreakpointMovedError} while a refused place stands.
   * @example
   * this.assertNotRefused({ failure: 'Malformed breakpoint registration replacement' }) // throws that text
   */
  private assertNotRefused(registration: {
    failure?: string
    refusedAt?: VerifiedPlace
  }): void {
    if (registration.failure) throw new Error(registration.failure)
    // The adapter's latest news put the acknowledged breakpoint where its owner cannot use it.
    if (registration.refusedAt)
      throw new OwnedBreakpointMovedError(
        { line: this.line, column: this.column },
        registration.refusedAt,
      )
  }

  /**
   * Gives the session's registration only while its acknowledgement stands, for the two reads that never throw, {@link movedTo} and {@link verifiedPlace}.
   * @param session - The debug session whose adapter acknowledged the breakpoint.
   * @returns The registration, or `undefined` when the session has none, the adapter refused it, or its latest news names a place the owner refuses.
   * @example
   * this.standingRegistration(session)?.verifiedAt // => { line: 33, column: 5 }
   */
  private standingRegistration(session: vscode.DebugSession) {
    const registration = this.registrations.get(session.id)
    if (!registration) return undefined
    return registration.failure || registration.refusedAt
      ? undefined
      : registration
  }

  /**
   * Reads where the adapter currently has this breakpoint when it moved it to another line than requested, for a deadline text that must name that place while it fails a run; {@link ConfiguredBrowserRun} calls it when such a deadline expires.
   * Unlike {@link registration} it never throws: a refused, revoked or retired registration has no moved place, and neither has one the adapter moved to a place the owner refuses.
   * @param session - The debug session whose adapter acknowledged the breakpoint.
   * @returns The verified line and column of the current acknowledgement, or `undefined` when it is on the requested line, pending, refused or gone.
   * @example
   * owned.movedTo(session) // => { line: 35, column: 5 }
   */
  movedTo(session: vscode.DebugSession): VerifiedPlace | undefined {
    return this.standingRegistration(session)?.receipt?.movedTo
  }

  /**
   * Asks the adapter where it has this breakpoint now and refuses a verified binding on another line than the declared one, for an owner whose first reply was pending and named no position; {@link OwnedNodeTestRun} calls it before it resumes the test.
   * A binding the adapter does not report, or one that is still unverified, decides nothing: the pause check remains.
   * Both editors answer a breakpoint requested at column 1 without a column once the adapter sent news about it, so the binding is read as {@link ConfiguredBrowserRun} reads it: a missing column is taken from the adapter's own report ({@link reportedPlace}, {@link completeBindingPlace}), and without one the line decides. A verified binding on the declared line refuses nothing here, at any column or with none, and the owner's check of its pause at the declared column remains.
   * @param session - The debug session whose adapter holds the breakpoint.
   * @param signal - The caller's cancellation: an adapter that never answers this read must not hold a run that is being stopped.
   * @param timeoutMs - The read's own bound; a caller that already runs under a shared deadline passes that deadline's length, so only the signal ends the wait. Defaults to the active bound.
   * @throws When the adapter reports the breakpoint verified on another line than declared ({@link boundElsewhereRefusalText}); the text names both positions, or the bound line when no column is known. Any column of the declared line is accepted. When the run is cancelled, or the adapter does not answer within the active bound, the wait ends with that reason.
   * @example
   * await owned.assertBoundAsDeclared(session, signal) // throws 'Declared breakpoint 20:5 is bound at 21:12; …'
   */
  async assertBoundAsDeclared(
    session: vscode.DebugSession,
    signal: AbortSignal,
    timeoutMs?: number,
  ): Promise<void> {
    const answered = verifiedLineSchema.safeParse(
      await awaitResponse(
        session.getDebugProtocolBreakpoint(this.breakpoint),
        'owned breakpoint binding',
        signal,
        timeoutMs,
      ),
    ).data
    if (!answered) return
    // The editor may have dropped the column the adapter reported; without any column only the line is known.
    const bound = completeBindingPlace(
      answered,
      this.reportedPlace(session),
    ) ?? { line: answered.line }
    if (this.isAwayFromDeclared(bound))
      throw new StopNotPlacedError(
        boundElsewhereRefusalText(
          { line: this.line, column: this.column },
          bound,
        ),
      )
  }

  /**
   * Tells {@link assertBoundAsDeclared} whether a verified binding names another place than the requested position.
   * @param bound - The binding's line and, when one is known, its column.
   * @returns `true` for another line, unless the owner's rule accepts it; `false` for any column of the requested line, including a binding without a column.
   * @example
   * this.isAwayFromDeclared({ line: 20 }) // => false for an owner requested at 20:1
   */
  private isAwayFromDeclared(bound: {
    line: OneBasedLine
    column?: OneBasedColumn
  }): boolean {
    // The owner takes any column of the declared line, so another column of it is no move.
    return (
      bound.line !== this.line &&
      !this.isOnAcceptedOtherLine({ verified: true, ...bound })
    )
  }

  /**
   * Reads where the adapter currently has this breakpoint verified, on the requested line or on another line the owner's rule accepted, so a pause can be compared with that exact line before the run binds the stop; {@link ConfiguredBrowserRun} asks it for every pause it admits.
   * Like {@link movedTo} it never throws.
   * @param session - The debug session whose adapter acknowledged the breakpoint.
   * @returns The verified line and column, or `undefined` while pending, without a whole position, or when refused or gone.
   * @example
   * owned.verifiedPlace(session) // => { line: 33, column: 5 } for a breakpoint verified on its requested line 33
   */
  verifiedPlace(session: vscode.DebugSession): VerifiedPlace | undefined {
    return this.standingRegistration(session)?.verifiedAt
  }

  /**
   * Reads where the adapter has this breakpoint verified now, with the column only when the adapter or the editor named one, for a Bun run's late arming and for the judgment of a pause by its place ({@link VscodeNodeServerDebugger}).
   * Unlike {@link verifiedPlace} a verified binding that names a line alone counts; unlike it, a binding the adapter's latest news withdrew (unverified) counts as none. The adapter's latest report decides: news without a column that names another line than the standing position moves the place to that line, column unknown, and news without a column on a line the owner refuses leaves no place, as refused news with a column does. Like {@link movedTo} it never throws.
   * @param session - The debug session whose adapter acknowledged the breakpoint.
   * @returns The verified line and, when known, the column; `undefined` while pending, refused, withdrawn (by unverified news or by news on a refused line) or gone.
   * @example
   * owned.boundPlace(session) // => { line: 14, column: 3 }, or { line: 14 } for a reply without a column; undefined after news { verified: true, line: 15 } for an owner requested at 14
   */
  boundPlace(
    session: vscode.DebugSession,
  ): { line: OneBasedLine; column?: OneBasedColumn } | undefined {
    const registration = this.standingRegistration(session)
    if (!registration || registration.unverifiedByNews) return undefined
    // The learner removed or disabled the owned breakpoint in the editor: the adapter's cached place is not authority until it processes the replacement.
    if (this.isRetiredOrRemoved() || !this.isEnabledInEditor()) return undefined
    const { verifiedAt, verifiedLine } = registration
    // The adapter's latest line decides: news that put the breakpoint on a line the owner refuses leaves it no place.
    if (
      verifiedLine !== undefined &&
      !this.acknowledgesPosition({
        verified: true,
        line: verifiedLine,
        ...(verifiedAt?.line === verifiedLine
          ? { column: verifiedAt.column }
          : {}),
      })
    )
      return undefined
    // A whole position stands while the latest line agrees with it; news without a column on another line gives that line alone.
    if (
      verifiedAt &&
      (verifiedLine === undefined || verifiedLine === verifiedAt.line)
    )
      return verifiedAt
    return verifiedLine === undefined ? undefined : { line: verifiedLine }
  }

  /**
   * Reads where the adapter itself has this breakpoint verified now under the acknowledged id the caller holds, for {@link ConfiguredBrowserRun} when the editor answers nothing for it at a pause (VS Code 1.145, Cycle 0095 C94-L1): like {@link verifiedPlace}, but nothing once the adapter's latest news called the breakpoint unverified, and nothing for a registration the adapter acknowledged under another id since the caller read its id (a re-registration while the editor was asked).
   * @param session - The debug session whose adapter acknowledged the breakpoint.
   * @param breakpointId - The adapter's id of the acknowledged registration the caller read before it asked the editor.
   * @returns The verified line and column; `undefined` while pending, refused, gone, unverified by later news, or acknowledged under another id.
   * @example
   * owned.adapterVerifiedPlace(session, 12) // => { line: 296, column: 22 }; undefined once a new registration was acknowledged as id 99
   */
  adapterVerifiedPlace(
    session: vscode.DebugSession,
    breakpointId: number,
  ): VerifiedPlace | undefined {
    const registration = this.standingRegistration(session)
    // A place of another acknowledged registration, or one the adapter's news withdrew, cannot stand in for the id the caller holds.
    if (
      registration?.receipt?.breakpointId !== breakpointId ||
      registration.unverifiedByNews
    )
      return undefined
    return registration.verifiedAt
  }

  /**
   * Reads where the adapter itself last reported this breakpoint verified, in its registration reply or in a later `breakpoint` event, whether the owner accepts that place or refuses it; {@link ConfiguredBrowserRun} asks it for the column of a binding the editor answered without one.
   * The tracker reads the adapter's messages before the editor does, so this place keeps the column the editor drops for a breakpoint requested at column 1. Like {@link movedTo} it never throws.
   * @param session - The debug session whose adapter acknowledged the breakpoint.
   * @returns
   * - The refused line and column while the adapter's latest report is refused for its place
   * - Otherwise the verified line and column of the standing acknowledgement
   * - `undefined` while pending, when no report named a whole position, and when the registration was refused for another reason or is gone
   * @example
   * owned.reportedPlace(session) // => { line: 32, column: 11 } for a breakpoint requested at 27:1 that the adapter verified at 32:11
   */
  reportedPlace(session: vscode.DebugSession): VerifiedPlace | undefined {
    return this.refusedPlace(session) ?? this.verifiedPlace(session)
  }

  /**
   * Reads the adapter's later news about the acknowledged breakpoint, a DAP `breakpoint` event; the run forwards every event of a selected session. A pending registration that the adapter verifies when its module loads gains its place here, so a deadline can name a moved place and a pause is compared with the bound line.
   * An event that names a place the owner refuses is the adapter's news that the breakpoint is no longer where its owner can use it: {@link registration} then fails with an {@link OwnedBreakpointMovedError}, as the first reply is refused for the same place, so no input is sent for a stop that cannot be captured; a later event that names an accepted place restores the receipt. An event for another source, or one that names no whole position, is not taken.
   * @param session - The debug session that sent the event.
   * @param event - Any DAP event of that session.
   * @example
   * owned.onEvent(session, { seq: 9, type: 'event', event: 'breakpoint', body: { reason: 'changed', breakpoint: { id: 4, verified: true, line: 35, column: 5 } } })
   */
  onEvent(session: vscode.DebugSession, event: DebugProtocol.Event): void {
    if (event.event !== 'breakpoint' || this.retirement) return
    const acknowledged = this.acknowledgedRegistration(session)
    if (acknowledged)
      this.takeBreakpointNews(
        acknowledged.registration,
        acknowledged.receipt,
        event,
      )
  }

  /**
   * Gives {@link onEvent} the session's registration only when the adapter acknowledged the owned breakpoint, since only an acknowledged breakpoint has news.
   * @param session - The debug session that sent the event.
   * @returns The registration with its receipt, or `undefined` when the session has none, the adapter has not answered yet, or it refused the request. A registration whose latest news names a refused place is given, so later news can restore it.
   * @example
   * this.acknowledgedRegistration(session)?.receipt.breakpointId // => 4
   */
  private acknowledgedRegistration(session: vscode.DebugSession) {
    const registration = this.registrations.get(session.id)
    if (!registration?.receipt || registration.failure) return undefined
    return { registration, receipt: registration.receipt }
  }

  /**
   * Tells {@link ownedBreakpointOfEvent} whether a breakpoint the adapter reports is verified and lies in the owned source; news that names no source is taken as the owned one's.
   * @param breakpoint - The breakpoint of a `breakpoint` event.
   * @returns `false` for an unverified breakpoint and for one that names another file.
   * @example
   * this.isVerifiedInOwnedSource({ id: 4, verified: true, source: { path: '/other/file.ts' } }) // => false
   */
  private isVerifiedInOwnedSource(
    breakpoint: z.infer<typeof breakpointEventSchema>['breakpoint'],
  ): boolean {
    if (!breakpoint.verified) return false
    // Two spellings of one file (symlinked folder, /private prefix, case on macOS and Windows) are the owned source; only another file differs.
    return !(
      breakpoint.source?.path &&
      canonicalFsPath(breakpoint.source.path) !== canonicalFsPath(this.path)
    )
  }

  /**
   * Reads the breakpoint a `breakpoint` event reports when it is news about the acknowledged owned one; called by {@link takeBreakpointNews}.
   * @param event - A DAP `breakpoint` event of the session.
   * @param receipt - The receipt of the adapter's acknowledgement, whose breakpoint id tells the owned breakpoint from every other.
   * @returns The reported breakpoint, or `undefined` for a body that does not parse, another breakpoint's id, an unverified breakpoint and another source.
   * @example
   * this.ownedBreakpointOfEvent(event, receipt) // => { id: 4, verified: true, line: 35, column: 5 }
   */
  private ownedBreakpointOfEvent(
    event: DebugProtocol.Event,
    receipt: RegistrationReceipt,
  ) {
    const parsed = breakpointEventSchema.safeParse(event.body)
    if (!parsed.success) return undefined
    const { breakpoint } = parsed.data
    if (breakpoint.id !== receipt.breakpointId) return undefined
    return this.isVerifiedInOwnedSource(breakpoint) ? breakpoint : undefined
  }

  /**
   * Tells whether a `breakpoint` event withdraws the acknowledged owned breakpoint, for {@link takeBreakpointNews}: the adapter calls it unverified (js-debug sends such news when the script that held the binding is reloaded), removes it (reason `removed`), or moves the same id to another source file.
   * @param event - A DAP `breakpoint` event of the session.
   * @param receipt - The receipt whose breakpoint id tells the owned breakpoint from every other.
   * @returns `true` for news about the owned id that is unverified, a removal, or a verified binding in another file; `false` for every other event.
   * @example
   * this.isWithdrawalNewsOfOwned({ seq: 9, type: 'event', event: 'breakpoint', body: { reason: 'removed', breakpoint: { id: 4, verified: true, line: 14 } } }, receipt) // => true for a receipt of id 4
   */
  private isWithdrawalNewsOfOwned(
    event: DebugProtocol.Event,
    receipt: RegistrationReceipt,
  ): boolean {
    const parsed = breakpointEventSchema.safeParse(event.body)
    if (!parsed.success) return false
    const { reason, breakpoint } = parsed.data
    if (breakpoint.id !== receipt.breakpointId) return false
    // A removal, an unverified report, or the same id in another file leaves no binding in the owned source.
    return (
      reason === 'removed' ||
      !breakpoint.verified ||
      !this.isVerifiedInOwnedSource(breakpoint)
    )
  }

  /**
   * Records where the adapter's news puts the acknowledged breakpoint; called by {@link onEvent} for a `breakpoint` event of a session whose registration is acknowledged.
   * @param registration - The session's registration, which gains the verified place and a rebuilt receipt, or the refused place.
   * @param receipt - The registration's receipt as it stood when the event arrived.
   * @param event - The DAP `breakpoint` event.
   * @example
   * this.takeBreakpointNews(registration, receipt, { seq: 9, type: 'event', event: 'breakpoint', body: { reason: 'changed', breakpoint: { id: 4, verified: true, line: 35, column: 5 } } })
   */
  private takeBreakpointNews(
    registration: {
      receipt?: RegistrationReceipt
      refusedAt?: VerifiedPlace
    } & VerifiedRegistration,
    receipt: RegistrationReceipt,
    event: DebugProtocol.Event,
  ): void {
    // News that withdraws the acknowledged breakpoint (unverified, removed, or moved to another file) leaves its earlier place standing for every reader but the adapter stand-in and {@link boundPlace}, which must not bind a place the adapter withdrew.
    if (this.isWithdrawalNewsOfOwned(event, receipt)) {
      registration.unverifiedByNews = true
      return
    }
    const breakpoint = this.ownedBreakpointOfEvent(event, receipt)
    if (!breakpoint) return
    const { verifiedAt, ...moved } = this.verifiedPlaces(breakpoint)
    if (!verifiedAt) {
      if (breakpoint.line === undefined) return
      // News that names a line but no column is the adapter's latest word on the line, for {@link boundPlace}: a line the owner refuses withdraws the bound place.
      registration.verifiedLine = breakpoint.line
      // A line the owner accepts still verifies the breakpoint there, which lifts an earlier withdrawal and an earlier refusal.
      if (this.acknowledgesPosition(breakpoint)) {
        const columnIsStale = Boolean(
          registration.refusedAt || registration.unverifiedByNews,
        )
        registration.unverifiedByNews = false
        // A refused or withdrawn place no longer stands, and the column of the place before it is unknown now: a column-bearing report must come before it is used again.
        if (columnIsStale) {
          registration.refusedAt = undefined
          registration.verifiedAt = undefined
        }
      }
      return
    }
    // The adapter moved the acknowledged breakpoint to a place the owner refuses: the earlier receipt no longer stands.
    if (!this.acknowledgesPosition(breakpoint)) {
      registration.refusedAt = verifiedAt
      return
    }
    // Only the adapter's new verified news lifts a withdrawal; a place the owner's changed rule takes again ({@link retakeRefusedPlace}) does not.
    registration.unverifiedByNews = false
    this.standAt(registration, receipt, verifiedAt, moved)
  }

  /**
   * Makes the acknowledged breakpoint stand at a verified place: the refused place is cleared and the receipt rebuilt, so a place of an earlier reply never outlives the adapter's news; called by {@link takeBreakpointNews} and {@link retakeRefusedPlace}.
   * @param registration - The session's registration.
   * @param receipt - The receipt as it stood; its ids are kept.
   * @param verifiedAt - Where the adapter verified the breakpoint.
   * @param moved - `{ movedTo }` when that place is on another line than requested, `{}` otherwise ({@link verifiedPlaces}).
   * @example
   * this.standAt(registration, receipt, { line: 35, column: 5 }, { movedTo: { line: 35, column: 5 } })
   */
  private standAt(
    registration: {
      receipt?: RegistrationReceipt
      refusedAt?: VerifiedPlace
    } & VerifiedRegistration,
    receipt: RegistrationReceipt,
    verifiedAt: VerifiedPlace,
    moved: { movedTo?: VerifiedPlace },
  ): void {
    registration.refusedAt = undefined
    registration.verifiedAt = verifiedAt
    // The whole position is the latest report, so a line named earlier without a column no longer decides {@link boundPlace}.
    registration.verifiedLine = verifiedAt.line
    registration.receipt = {
      sessionId: receipt.sessionId,
      requestSequence: receipt.requestSequence,
      breakpointId: receipt.breakpointId,
      status: 'bound',
      ...moved,
    }
  }

  /**
   * Gives {@link retakeRefusedPlace} the place news was refused at when the owner's rule accepts it now.
   * @param refusedAt - Where the adapter's news put the acknowledged breakpoint when the owner refused it; `undefined` when no news was refused.
   * @returns The place, or `undefined` when nothing was refused or the owner's rule still refuses the place.
   * @example
   * this.refusedPlaceNowAccepted({ line: 32, column: 11 }) // => { line: 32, column: 11 } once the rebuilt rule accepts line 32
   */
  private refusedPlaceNowAccepted(
    refusedAt: VerifiedPlace | undefined,
  ): VerifiedPlace | undefined {
    return refusedAt &&
      this.acknowledgesPosition({ verified: true, ...refusedAt })
      ? refusedAt
      : undefined
  }

  /**
   * Judges the place the adapter's latest news put the acknowledged breakpoint at once more, after its owner's rule changed; {@link ConfiguredBrowserRun} calls it when the debugger's own break locations accept a place the source map alone refused ({@link StopBinding.registeredStop}).
   * Only news can be judged again: a registration reply that was refused keeps its failure, because the reply's breakpoint was never taken as the owned one, and its owner requests the breakpoint again instead.
   * @param session - The debug session whose adapter sent the news.
   * @returns `true` when the session's acknowledged breakpoint had a refused place that the owner's rule now accepts, and the receipt stands there; `false` otherwise, and nothing changes.
   * @example
   * owned.retakeRefusedPlace(session) // => true for news at 32:11 that the rebuilt rule accepts
   */
  retakeRefusedPlace(session: vscode.DebugSession): boolean {
    const acknowledged = this.acknowledgedRegistration(session),
      refusedAt = this.refusedPlaceNowAccepted(
        acknowledged?.registration.refusedAt,
      )
    // Nothing was refused by news, or the owner's rule still refuses the place.
    if (!acknowledged || !refusedAt) return false
    const { verifiedAt, ...moved } = this.verifiedPlaces({
      verified: true,
      ...refusedAt,
    })
    this.standAt(
      acknowledged.registration,
      acknowledged.receipt,
      verifiedAt ?? refusedAt,
      moved,
    )
    return true
  }

  /** Waits for the chosen adapter's ACK without claiming that a lazy module has loaded; runtime preparation calls this before input. @example (await owned.registered(session, signal)).status // 'pending' */
  async registered(
    session: vscode.DebugSession,
    signal: AbortSignal,
  ): Promise<RegistrationReceipt> {
    return waitUntil(
      () => this.registration(session),
      'acknowledged native breakpoint registration',
      ACTIVE_TIMEOUT_MS,
      signal,
    )
  }

  /** Waits for actual adapter retirement as well as editor identity removal; an editor-only disappearance is insufficient. @example await owned.retire(selected, signal) */
  async retire(
    session: vscode.DebugSession,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.retired) return
    if (this.retirement)
      throw new Error('Breakpoint retirement already pending')
    // The learner already removed it and the editor's latest replacement for this session excluded it; no further request will confirm removal.
    if (
      !vscode.debug.breakpoints.some(
        (breakpoint) => breakpoint.id === this.breakpoint.id,
      ) &&
      this.registrations.get(session.id)?.index === -1
    ) {
      await waitUntil(
        async () =>
          (await awaitResponse(
            session.getDebugProtocolBreakpoint(this.breakpoint),
            'owned breakpoint retirement',
            signal,
          )) === undefined,
        'adapter release of the learner-removed owned breakpoint',
        ACTIVE_TIMEOUT_MS,
        signal,
      )
      signal.throwIfAborted()
      this.registrations.clear()
      this.answeredIdsBySession.clear()
      this.requestedPositions.clear()
      ownedBreakpointLedger.forget([this.breakpoint])
      this.retired = true
      return
    }
    // Read the acknowledged id before removal clears the registrations.
    const retirement = (this.retirement = {
      sessionId: session.id,
      ownedBreakpointId: this.registrations.get(session.id)?.receipt
        ?.breakpointId,
      verifiedAt: this.registrations.get(session.id)?.verifiedAt,
      confirmed: false,
    })
    this.remove()
    // What the last look found, so a retirement that never completes names the step it waited at (Cycle 0136, E-F2).
    let isStillListed = true,
      isStillReported: boolean | undefined
    try {
      await waitUntil(
        async () => {
          if (this.retirement?.failure) throw new Error(this.retirement.failure)
          isStillListed = vscode.debug.breakpoints.some(
            (breakpoint) => breakpoint.id === this.breakpoint.id,
          )
          if (!retirement.confirmed || isStillListed) return false
          const remaining = await awaitResponse(
            session.getDebugProtocolBreakpoint(this.breakpoint),
            'owned breakpoint retirement',
            signal,
          )
          isStillReported = remaining !== undefined
          return !isStillReported
        },
        'confirmed owned breakpoint retirement',
        ACTIVE_TIMEOUT_MS,
        signal,
      )
    } catch (error) {
      if (!(error instanceof WaitTimeoutError)) throw error
      throw new Error(
        `${error.message} (${retirementWaitState(retirement, isStillListed, isStillReported)})`,
      )
    }
    signal.throwIfAborted()
    this.retired = true
  }

  /** Releases only the acquired editor breakpoint during cancellation; it never clears a whole source or another owner's breakpoints. @example owned.remove() */
  remove(): void {
    this.registrations.clear()
    // A removed breakpoint names no later pause: an id it had may hit another owner's stop at the same place (D19), and a late answer to an earlier request gives it none.
    this.answeredIdsBySession.clear()
    this.requestedPositions.clear()
    vscode.debug.removeBreakpoints([this.breakpoint])
    ownedBreakpointLedger.forget([this.breakpoint])
  }
}
