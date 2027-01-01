import { OperationRefusal } from '../configuredOperations'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import type { OperationRefused } from '../runtime'

/** The refusals another selector can settle: the control was not there, not usable or of another kind. A secret's own refusals are not among them, nor is a key's ({@link SECRET_KEY_REASON}). */
const SELECTOR_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'INPUT_NOT_ACCEPTED',
  'CONTROL_KIND_NOT_SUPPORTED',
])

/** The reason of a key that would have gone to a secret control. */
const SECRET_KEY_REASON = 'press-secret-control'

/**
 * Says whether a run can go on after it refused an operation, and gives what the run resource then shows; called by {@link ConfiguredBrowserRun} for whatever ended an operation's dispatch.
 *
 * Why it exists: a wrong guess of a control ended the whole run, and with it the learner's agreement and the application's start, although nothing had been sent (API 1.68). The run may take the operation again with another selector only when that changes nothing but where the input goes: nothing reached the page, the refusal is about the target, and no secret of the learner is involved. The corrected operation goes through every check again, so no key or text reaches a secret control by it.
 *
 * @param refusal - What the dispatch threw.
 * @param operation - The operation as it was to be sent.
 * @returns The refusal's fields with what to do next; `undefined` when the run ends as before: another failure, an input or a focus step that reached the page, a condition or an option that no selector settles, or an operation with the learner's own secret.
 * @example operationRefusedOf(refusal, { kind: 'press', title: 'Leave the field', key: 'Tab', after })?.next // => 'Nothing was sent and the run is ready for operation 2. …'
 */
export function operationRefusedOf(
  refusal: unknown,
  operation: RepositoryOperation,
): OperationRefused | undefined {
  if (!(refusal instanceof OperationRefusal)) return undefined
  const { operationIndex, code, reason, message, path } = refusal
  const target = `operations[${operationIndex - 1}]`
  const isUntouched =
    refusal.sent === 'not-sent' && refusal.sideEffects === 'none'
  // At the operation itself only a key names a reason, the element it would have gone to; without one the page is the problem: it left the application's origin.
  const isAboutTarget =
    SELECTOR_REFUSAL_CODES.has(code) &&
    reason !== SECRET_KEY_REASON &&
    (path === `${target}.selector` || (path === target && reason !== undefined))
  const holdsLearnerSecret = operation.kind === 'text' && operation.secret
  if (!isUntouched || !isAboutTarget || holdsLearnerSecret || !path)
    return undefined
  return {
    operationIndex,
    code,
    ...(reason === undefined ? {} : { reason }),
    path,
    message,
    sent: 'not-sent',
    next: `Nothing was sent and the run is ready for operation ${operationIndex}. Do not start a new run for another selector: call codebook_action with action repository-operation, a new key and correctedSelector, the selector of the control this operation is meant for. Everything else of the operation stays as declared. If no selector can do it, stop the run.`,
  }
}
