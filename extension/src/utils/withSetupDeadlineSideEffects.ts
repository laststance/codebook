import { ERROR_RECOVERY, StudyError } from '../errors'
import {
  SETUP_DEADLINE_AFTER_READINESS_RECOVERY,
  UNCODED_SETUP_DEADLINE_TEXT,
} from '../nextRefusals'
import type { ConfiguredRuntimeView } from '../runtime'

/** Recovery text for a `VITE_SETUP_DEADLINE` after a standalone custom Vite readiness request was sent, suppressing automatic retry advice while custom middleware side effects remain unknown without claiming delivery on an unanswered request. */
const VITE_CUSTOM_SETUP_DEADLINE_RECOVERY =
  "Codebook's own readiness request for the entry path was sent to the custom Vite server before this deadline (details.readinessRequest holds the HTTP status if the server answered, or outcome timeout/error when no answer came), so the request may have reached custom server middleware and details.sideEffects is unknown, not none. Ask the learner before any new start, and never start again unasked. Check resourcesReleased and cleanupError in the run resource to confirm the owned server stopped. See codebook://help/repository-browser#VITE_SETUP_DEADLINE."

/**
 * Adds what Codebook's readiness request may have changed to the failure of a setup deadline that came after the request was sent: `details.sideEffects` `unknown`, `details.readinessRequest`, `details.router` `pages` once the entry resolved as a Pages route, and a recovery that asks the learner before another start.
 *
 * Why it exists: the setup deadline fails a run by its text (`NEXT_SETUP_DEADLINE(<variant>): …`, `VITE_SETUP_DEADLINE: …`, or the uncoded {@link UNCODED_SETUP_DEADLINE_TEXT}), whose static recovery offers a retry; once the readiness request ran the entry page's server code or custom Vite middleware, that retry could run a write again unasked. The run resource's `readinessRequest` says the request was sent, so the service completes the deadline's error where it builds it. Called by {@link StudyService} for a configured run's preparation error and for a runtime failure its state shows.
 * @param error - The run's error as the service built it.
 * @param run - The run's view: its readiness record and the route its entry resolved to.
 * @returns
 * - For `NEXT_SETUP_DEADLINE`, `VITE_SETUP_DEADLINE`, or `RUNTIME_FAILED` whose cause is the uncoded setup deadline, of a run whose readiness request was sent: a copy with the details and a recovery asking the learner before another start
 * - Otherwise `error` itself
 * @example
 * withSetupDeadlineSideEffects(new StudyError('RUNTIME_FAILED', 'Repository setup deadline exceeded'), { readinessRequest: { state: 'closed', sentAtMs: 12.5, status: 200 } }).details
 * // => { sideEffects: 'unknown', readinessRequest: { state: 'closed', sentAtMs: 12.5, status: 200 } }
 */
export function withSetupDeadlineSideEffects(
  error: StudyError,
  run:
    Pick<ConfiguredRuntimeView, 'readinessRequest' | 'nextRoute'> | undefined,
): StudyError {
  const readinessRequest = run?.readinessRequest,
    isSetupDeadline =
      error.code === 'NEXT_SETUP_DEADLINE' ||
      error.code === 'VITE_SETUP_DEADLINE' ||
      (error.code === 'RUNTIME_FAILED' &&
        error.causeDetail.startsWith(UNCODED_SETUP_DEADLINE_TEXT))
  // A deadline before the request was sent ran no server code of the entry, and any other failure keeps its own words.
  if (!readinessRequest || !isSetupDeadline) return error
  const recovery =
    error.code === 'VITE_SETUP_DEADLINE'
      ? VITE_CUSTOM_SETUP_DEADLINE_RECOVERY
      : `${SETUP_DEADLINE_AFTER_READINESS_RECOVERY} ${error.recoveryOverride ?? ERROR_RECOVERY[error.code]}`
  return new StudyError(
    error.code,
    error.message,
    error.causeDetail,
    recovery,
    undefined,
    {
      ...error.details,
      sideEffects: 'unknown',
      readinessRequest,
      // Only a resolved Pages route names its router: before the manifests answer, the router is not known.
      ...(run?.nextRoute?.router === 'pages' ? { router: 'pages' } : {}),
    },
  )
}
