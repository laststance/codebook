import { ERROR_RECOVERY, type ErrorCode } from '../errors'
import type { OperationFailure } from '../runtime'

/** Pre-send operation refusal codes whose static {@link ERROR_RECOVERY} assumes no prior side effects and automatic retry after fixing the config. */
const PRE_SEND_RETRY_OPERATION_CODES: ReadonlySet<ErrorCode> = new Set([
  'OPTION_NOT_AVAILABLE',
  'INPUT_NOT_ACCEPTED',
  'CONTROL_KIND_NOT_SUPPORTED',
  'SECRET_INPUT_FROM_CHAT',
  'SECRET_INPUT_VISIBLE',
  'NAVIGATION_NOT_SETTLED',
])

/**
 * Resolves the MCP error recovery text for an operation refusal, keeping per-error recovery aligned with run-wide `sideEffects: "unknown"`.
 * Called by {@link StudyService.operationRefusalError} so a pre-send refusal on a run with earlier operations or standalone custom-Vite readiness GET never instructs an unasked retry.
 * @param code - The operation refusal's error code.
 * @param failure - The run's first operation failure.
 * @param recoveryOverride - Explicit variant recovery restored from the failure text, if any.
 * @returns The recovery override string, or `undefined` to use the code's static {@link ERROR_RECOVERY}.
 * @example
 * describeOperationFailureRecovery('OPTION_NOT_AVAILABLE', { code: 'OPTION_NOT_AVAILABLE', operationIndex: 1, sent: 'not-sent', sideEffects: 'unknown', logId: 'r1#1' })
 */
export function describeOperationFailureRecovery(
  code: ErrorCode,
  failure: OperationFailure,
  recoveryOverride?: string,
): string | undefined {
  if (code === 'OPERATION_AFTER_NOT_MET')
    return ERROR_RECOVERY.OPERATION_AFTER_NOT_MET.replace(
      '<n>',
      String(failure.operationIndex),
    )
  if (recoveryOverride !== undefined) return recoveryOverride
  if (
    failure.sideEffects !== 'unknown' ||
    !PRE_SEND_RETRY_OPERATION_CODES.has(code)
  )
    return undefined
  // Align individual error recovery with details.sideEffects "unknown" so clients never auto-retry when earlier operations or custom readiness GET already ran.
  const sentClause =
    failure.sent === 'sent'
      ? `Operation ${failure.operationIndex} was sent and changes the app made are not undone`
      : `Operation ${failure.operationIndex} was not sent, but earlier activity in this run (such as a prior operation or project readiness/middleware request) may already have had side effects`
  return `Audience: chat. ${sentClause} (details.sideEffects is "unknown"). Check the run resource and ask the learner before fixing the configuration or starting any new run; never retry automatically. Recovery: ask the learner before any new run. Side effects: unknown. See codebook://help/repository-browser#${code}.`
}

/**
 * Words the structured fields an agent reads on the error of a failed operation: the run, the operation, the configuration path to fix, whether anything was sent, the side effects it may have had, a retry rule and the id of the Output > Codebook line (DX-5).
 * Called by the service when it describes a version 3 run's failure ({@link StudyService.runtimeFailureError}).
 * @param failure - The run's first operation failure.
 * @param runUri - The run's resource address, when the caller has it.
 * @returns The fields (plus `reason` for an `INPUT_NOT_ACCEPTED` failure that has one); `retry` is "fix the configuration, then one new run" when nothing of the run reached the page (not sent and no side effects), and "never retry automatically; ask the learner" once the input of this or an earlier operation was sent.
 * @example
 * describeOperationFailureDetails({ code: 'OPTION_NOT_AVAILABLE', operationIndex: 1, path: 'operations[0].value', sent: 'not-sent', sideEffects: 'none', logId: 'r1#1' }, 'codebook://run/r1')
 * // => { runUri: 'codebook://run/r1', operationIndex: 1, path: 'operations[0].value', sent: 'not-sent', sideEffects: 'none', retry: 'Fix the configuration, then start one new run.', logId: 'r1#1' }
 */
export function describeOperationFailureDetails(
  failure: OperationFailure,
  runUri?: string,
): Record<string, unknown> {
  return {
    ...(runUri === undefined ? {} : { runUri }),
    operationIndex: failure.operationIndex,
    ...(failure.path === undefined ? {} : { path: failure.path }),
    sent: failure.sent,
    sideEffects: failure.sideEffects,
    retry:
      failure.sent === 'not-sent' && failure.sideEffects === 'none'
        ? 'Fix the configuration, then start one new run.'
        : 'Never retry automatically; ask the learner.',
    logId: failure.logId,
    // A press refusal names its closed reason so the agent can follow the fix for it.
    ...(failure.code === 'INPUT_NOT_ACCEPTED' && failure.reason !== undefined
      ? { reason: failure.reason }
      : {}),
  }
}
