import { SET_UP_SAVED_SESSION_COMMAND } from '../constants'
import type { SignInRequiredReason } from '../constants'
import type {
  OperationNumber,
  OperationSideEffects,
  RunId,
} from '../domainTypes'
import type { BrowserSessionStart } from '../runtime'
import type { SavedSessionStatus } from '../runtimeSupport/savedSessionTypes'

/** What the service knows of a run when it words a sign-in refusal: the service's run id, which profile the run used and the saved-session status it read at admission. */
export type SignInRunFacts = {
  runId: RunId
  session?: BrowserSessionStart
  savedSession?: SavedSessionStatus
}

/**
 * Builds the `details` of a `SIGN_IN_REQUIRED` error: the reason, which profile the run used, the saved-session state at its start, the setup command, and the DX-5 fields that decide a retry.
 *
 * Called by {@link StudyService} for a refusal at preparation and for one after an operation; the learner-facing command name is the same one the editor's notice offers. Holds no path, cookie or token. The retry rule follows the refusal: a run that declared `session: "fresh"` (it reads `session: 'fresh'` without `savedSession`, which every other version 3 run reads at admission) drops the declaration instead of a setup, and `session-cookie-only` sets up again only with the app's own keep-me-signed-in choice.
 * @param input - `reason` and `session` as the run recorded them; `savedSession` as read at admission (absent when the run declared a fresh profile); `sent` and `logId` as the failure recorded them; `runUri` when the caller has it.
 * @returns The details object.
 * @example
 * describeSignInRequiredDetails({ reason: 'no-saved-session', session: 'fresh', savedSession: { available: false, state: 'none' }, sent: 'not-sent', logId: 'r1#start' })
 * // => { reason: 'no-saved-session', session: 'fresh', savedSession: { state: 'none' }, command: 'codebook.setUpSavedSession', sent: 'not-sent', sideEffects: 'none', retry: 'Ask the learner to set up the saved session, then start one new run.', logId: 'r1#start' }
 * describeSignInRequiredDetails({ reason: 'no-saved-session', session: 'fresh', sent: 'not-sent', logId: 'r1#start' }).retry
 * // => 'Remove session: "fresh" from the configuration, then start one new run.'
 */
export function describeSignInRequiredDetails(input: {
  reason: SignInRequiredReason
  session?: BrowserSessionStart
  savedSession?: SavedSessionStatus
  sent: 'sent' | 'not-sent'
  sideEffects?: OperationSideEffects
  operationIndex?: OperationNumber
  runUri?: string
  logId: string
}): Record<string, unknown> {
  const sideEffects =
    input.sideEffects ?? (input.sent === 'sent' ? 'unknown' : 'none')
  return {
    ...(input.runUri === undefined ? {} : { runUri: input.runUri }),
    reason: input.reason,
    ...(input.session === undefined ? {} : { session: input.session }),
    ...(input.savedSession === undefined
      ? {}
      : {
          savedSession: {
            state: input.savedSession.state,
            ...(input.savedSession.setupAt === undefined
              ? {}
              : { setupAt: input.savedSession.setupAt }),
          },
        }),
    // A package below the root has no setup to offer, so it names no command.
    ...(input.reason === 'package-root-fresh-session'
      ? {}
      : { command: SET_UP_SAVED_SESSION_COMMAND }),
    ...(input.operationIndex === undefined
      ? {}
      : { operationIndex: input.operationIndex }),
    sent: input.sent,
    sideEffects,
    retry:
      sideEffects === 'none'
        ? setUpRetryOf(input)
        : 'Never retry automatically; ask the learner.',
    logId: input.logId,
  }
}

/**
 * Words the retry of a `SIGN_IN_REQUIRED` that reached nothing in the app, by what can change the next run's page.
 * @param input - The refusal's reason and the profile the run used.
 * @returns
 * - a run that declared `session: "fresh"`: drop the declaration
 * - `session-cookie-only`: a new setup only with the app's keep-me-signed-in choice
 * - otherwise: the learner sets up the saved session
 * @example setUpRetryOf({ reason: 'redirected-to-sign-in', session: 'saved' }) // => 'Ask the learner to set up the saved session, then start one new run.'
 */
function setUpRetryOf(input: {
  reason: SignInRequiredReason
  session?: BrowserSessionStart
  savedSession?: SavedSessionStatus
}): string {
  if (input.reason === 'package-root-fresh-session')
    return 'Do not set up a saved session: without apiServer this app cannot sign in below the root in this version. Change the flow to one that needs no sign-in; a Vite or Expo app can instead declare apiServer and sign in inside the run (viteApiServer.signInInRun, expoWebQuickStart.apiServer.signInInRun). A Laravel application signs in inside the run without it, where its sign-in loads no new document (Inertia, wire:navigate): set entryPath to the sign-in page and leave that page out of signInPaths. Then start one new run.'
  // A fresh run without the status read at admission declared its fresh profile: a setup would not change its next run.
  if (input.session === 'fresh' && input.savedSession === undefined)
    return 'Remove session: "fresh" from the configuration, then start one new run.'
  if (input.reason === 'session-cookie-only')
    return "Ask the learner to set up the saved session again only when the app's sign-in page offers to keep them signed in (such as Remember me), choosing it; otherwise start no new run."
  return 'Ask the learner to set up the saved session, then start one new run.'
}
