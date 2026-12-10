import type { Protocol } from 'devtools-protocol'

import {
  configuredFactValueSchema,
  type ConfiguredObservation,
} from '../configuredStudySchemas'
import {
  CALLBACK_SCOPE_HELP,
  REDACTION_MASK,
  REPOSITORY_CAPTURED_TYPES,
  REPOSITORY_INSPECTION_TIMEOUT_MS,
  REPOSITORY_LITERAL_LIMIT_CHARS,
} from '../constants'
import type { RepositoryConfiguration } from '../repositoryConfigSchemas'

import { maskLearnerSecretText } from './maskLearnerSecretText'
import { maskStoredFact } from './maskStoredFact'
import { redactInspectedValue } from './redactInspectedValue'

/** Reason stored for a declared inspection whose evaluation threw (V8's side-effect refusal included); kept byte-for-byte, because saved studies carry it. */
const INSPECTION_REJECTED_REASON =
  'Evaluation unavailable or rejected for possible side effects.'

/** Reason stored for a declared inspection that evaluated without a bounded primitive at the exact frame. */
const INSPECTION_UNBOUNDED_REASON =
  'No bounded primitive value is available at this exact frame.'

/** The first name of an evaluated path: `revenue` of `revenue.length`, or the module object of a compiled import path. */
const FIRST_NAME = /^[A-Za-z_$][\w$]*/

/** Evaluates one expression on the paused call frame, as `Debugger.evaluateOnCallFrame` does. */
type EvaluateOnCallFrame = (
  parameters: Protocol.Debugger.EvaluateOnCallFrameRequest,
) => Promise<Protocol.Debugger.EvaluateOnCallFrameResponse>

/** A cause of an unavailable inspection that a required inspection's failure names ({@link requiredInspectionFailureMessage}): a getter V8 refused as a possible side effect, or a first name the paused frame does not define. */
type FailureCause = 'sideEffectRefused' | 'notDefinedInFrame'

/** Applies name, shape, env-value and learner-secret masking to one bounded inspection result; a colliding `type:` result becomes whole-value `[masked]` so Format 28 stays valid. */
function maskCapturedInspection(
  inspection: RepositoryConfiguration['inspections'][number],
  value: ConfiguredObservation['values'][string],
  maskKnownText: (text: string) => string,
  learnerSecrets?: ReadonlySet<string>,
): ConfiguredObservation['values'][string] | undefined {
  const redacted = redactInspectedValue(inspection, value)
  if (inspection.mode === 'type' && typeof redacted === 'string') {
    const matchesEnv = maskKnownText(redacted) !== redacted
    const matchesLearner =
      learnerSecrets !== undefined &&
      learnerSecrets.size > 0 &&
      maskLearnerSecretText(redacted, learnerSecrets) !== redacted
    if (matchesEnv || matchesLearner) return REDACTION_MASK
  }
  return maskStoredFact(redacted, maskKnownText, learnerSecrets)
}

/** Captures declared bounded facts for {@link ConfiguredBrowserRun}; an object or function is captured as its `{ type }` marker, because its members are not bounded, and explicit unavailability preserves other facts while the caller gates continuation. Beside the facts it lists, only when not empty, the inspections V8 refused as a possible side effect (`sideEffectRefused`) and those whose first name the paused frame does not define (`notDefinedInFrame`); both only word a required inspection's failure ({@link requiredInspectionFailureMessage}). @param maskKnownText - Masks the values a Vite run learned from its env files in a captured string; the identity for a run without such values. @param compiledImportOf - Rewrites a path whose first name is an import the compiler renamed ({@link webpackImportPathOf}); used only when that name is not in scope at the pause, and the fact keeps the declared path. @example await inspectConfiguredValues(evaluate, callFrameId, configuration.inspections, assertCurrent) */
export async function inspectConfiguredValues(
  evaluate: EvaluateOnCallFrame,
  callFrameId: string,
  inspections: RepositoryConfiguration['inspections'],
  assertCurrent: () => void,
  maskKnownText: (text: string) => string = (text) => text,
  compiledImportOf: (
    path: string,
  ) => { name: string; compiledPath: string } | undefined = () => undefined,
  learnerSecrets?: ReadonlySet<string>,
) {
  const values: ConfiguredObservation['values'] = {},
    unavailableValues: ConfiguredObservation['unavailableValues'] = [],
    failureCauses: Record<FailureCause, string[]> = {
      sideEffectRefused: [],
      notDefinedInFrame: [],
    }
  for (const inspection of inspections) {
    assertCurrent()
    const path = `${inspection.mode}:${inspection.path}`
    const evaluatedPath = await pathInScopeOf(
      evaluate,
      callFrameId,
      inspection.path,
      compiledImportOf(inspection.path),
    )
    assertCurrent()
    // A type inspection passes the path through a function, so a name the frame does not define throws ReferenceError (unavailable, like a value inspection) instead of a bare `typeof` answering "undefined".
    // Tag actual undefined, objects and functions before serialization: an object's members are not bounded, so only a fresh marker crosses the transport and application lookalike tags never do.
    const expression =
      inspection.mode === 'type'
        ? `((value) => typeof value)(${evaluatedPath})`
        : `((value) => typeof value === 'undefined' ? { type: 'undefined' } : value === null || typeof value === 'boolean' || typeof value === 'number' && value - value === 0 || typeof value === 'string' && value.length <= ${REPOSITORY_LITERAL_LIMIT_CHARS} ? value : typeof value === 'object' || typeof value === 'function' ? { type: typeof value } : void 0)(${evaluatedPath})`
    const response = await evaluate({
      callFrameId,
      expression,
      returnByValue: true,
      throwOnSideEffect: true,
      timeout: REPOSITORY_INSPECTION_TIMEOUT_MS,
    })
    assertCurrent()
    const bounded = boundedValueOf(response, inspection)
    if (bounded) {
      // Known env-file values and active learner secrets are masked by value, beside the name and shape redaction.
      const stored = maskCapturedInspection(
        inspection,
        bounded.value,
        maskKnownText,
        learnerSecrets,
      )
      // A mask can be longer than the value it hides: a text grown past the stored bound stays unavailable, so the study still saves.
      if (stored === undefined)
        unavailableValues.push({
          path,
          reason:
            'The value exceeds the stored bound once its secrets are masked.',
        })
      else values[path] = stored
      continue
    }
    // A refused getter or a name the frame lacks is listed for the failure's wording; any other unavailability is listed nowhere.
    const cause = failureCauseOf(response.exceptionDetails, evaluatedPath)
    if (cause) failureCauses[cause].push(path)
    const reason = response.exceptionDetails
      ? INSPECTION_REJECTED_REASON
      : INSPECTION_UNBOUNDED_REASON
    unavailableValues.push({ path, reason })
  }
  const { sideEffectRefused, notDefinedInFrame } = failureCauses
  return {
    values,
    unavailableValues,
    ...(sideEffectRefused.length ? { sideEffectRefused } : {}),
    ...(notDefinedInFrame.length ? { notDefinedInFrame } : {}),
  }
}

/**
 * Names the cause V8's answer proves for an unavailable inspection, if it proves one.
 *
 * Why: only V8's own side-effect refusal (a getter or another call under throwOnSideEffect) is told to the chat as a getter, and only its undeclared-name error for the evaluated path's first name as a name the paused frame lacks; a `TypeError`, a binding before its initialization or a value that is in scope but unbounded keeps the plain wording. Called by {@link inspectConfiguredValues} for each unavailable evaluation.
 * @param details - The `exceptionDetails` of the inspection's `Debugger.evaluateOnCallFrame` answer, if any.
 * @param evaluatedPath - The path the inspection evaluated (declared or compiled).
 * @returns
 * - `'sideEffectRefused'` for V8's side-effect refusal
 * - `'notDefinedInFrame'` for V8's `ReferenceError: <first name> is not defined`
 * - `undefined` for no exception or any other one
 * @example failureCauseOf({ exceptionId: 1, text: 'Uncaught', lineNumber: 0, columnNumber: 0, exception: { type: 'object', className: 'ReferenceError', description: 'ReferenceError: revenue is not defined' } }, 'revenue.length') // => 'notDefinedInFrame'
 * @example failureCauseOf(undefined, 'amount') // => undefined
 */
function failureCauseOf(
  details: Protocol.Runtime.ExceptionDetails | undefined,
  evaluatedPath: string,
): FailureCause | undefined {
  if (isSideEffectRefusal(details)) return 'sideEffectRefused'
  if (isUndeclaredFirstName(details, evaluatedPath)) return 'notDefinedInFrame'
  return undefined
}

/**
 * Chooses the path to evaluate for a declared inspection: the declared one, or the compiler's name for an import binding the pause does not hold under its source name.
 *
 * Why: the import's compiled name must be chosen before the inspection runs, and only when the source name is truly absent (a local of the same name wins); the probe is what proves the absence, because the evaluation itself would only report a thrown error. Called by {@link inspectConfiguredValues} for each inspection.
 * @param evaluate - Evaluates on the paused call frame.
 * @param callFrameId - The paused call frame.
 * @param declaredPath - The inspection path as declared.
 * @param compiledImport - The import rewrite of the path ({@link webpackImportPathOf}), if its first name is a renamed import.
 * @returns
 * - the compiled path when the rewrite exists and the source name throws `ReferenceError: <name> is not defined` on the frame
 * - the declared path otherwise
 * @example await pathInScopeOf(evaluate, 'frame-1', 'useSelector.name', { name: 'useSelector', compiledPath: 'react_redux__WEBPACK_IMPORTED_MODULE_4__.useSelector.name' }) // => 'react_redux__WEBPACK_IMPORTED_MODULE_4__.useSelector.name'
 */
async function pathInScopeOf(
  evaluate: EvaluateOnCallFrame,
  callFrameId: string,
  declaredPath: string,
  compiledImport: { name: string; compiledPath: string } | undefined,
): Promise<string> {
  if (compiledImport === undefined) return declaredPath
  const probe = await evaluate({
    callFrameId,
    expression: `void ${compiledImport.name}`,
    returnByValue: true,
    throwOnSideEffect: true,
    timeout: REPOSITORY_INSPECTION_TIMEOUT_MS,
  })
  // Only V8's undeclared-name error proves the source name absent; a binding before its initialization throws another message.
  return isUndeclaredFirstName(probe.exceptionDetails, compiledImport.name)
    ? compiledImport.compiledPath
    : declaredPath
}

/**
 * Reads the bounded fact an inspection's evaluation answered, if it answered one.
 *
 * Why: bare missing responses, oversized strings, nonfinite values, object handles and thrown, getter or proxy evaluations all stay unavailable, and a `type:` inspection must name a captured type. Called by {@link inspectConfiguredValues} for each evaluation.
 * @param response - The `Debugger.evaluateOnCallFrame` answer.
 * @param inspection - The declared inspection the answer is for.
 * @returns
 * - `{ value }` with the parsed fact when it is bounded
 * - `undefined` when the inspection is unavailable
 * @example boundedValueOf({ result: { type: 'number', value: 10 } }, { mode: 'value', path: 'limit', required: true }) // => { value: 10 }
 */
function boundedValueOf(
  response: Protocol.Debugger.EvaluateOnCallFrameResponse,
  inspection: RepositoryConfiguration['inspections'][number],
): { value: ConfiguredObservation['values'][string] } | undefined {
  const parsed = configuredFactValueSchema.safeParse(response.result.value)
  if (
    response.exceptionDetails ||
    response.result.objectId ||
    response.result.unserializableValue ||
    !parsed.success
  )
    return undefined
  // A type inspection names one of the captured types, never an arbitrary string.
  if (
    inspection.mode === 'type' &&
    !REPOSITORY_CAPTURED_TYPES.some((type) => type === parsed.data)
  )
    return undefined
  return { value: parsed.data }
}

/**
 * Says whether an evaluation was refused by V8's side-effect check (`throwOnSideEffect`), as opposed to an expression that threw for another reason (a name not in scope, a `TypeError`).
 *
 * Why: only a side-effect refusal means the declared value is a getter or another call Codebook will not run, so only then does the failure advise an optional inspection or a plain value. Called by {@link failureCauseOf} for each unavailable evaluation.
 * @param details - The `exceptionDetails` of a `Debugger.evaluateOnCallFrame` answer, if any.
 * @returns
 * - `true` for V8's `EvalError: Possible side-effect in debug-evaluate`
 * - `false` for no exception or any other one
 * @example isSideEffectRefusal({ exceptionId: 1, text: 'Uncaught', lineNumber: 0, columnNumber: 0, exception: { type: 'object', className: 'EvalError', description: 'EvalError: Possible side-effect in debug-evaluate' } }) // => true
 */
function isSideEffectRefusal(
  details: Protocol.Runtime.ExceptionDetails | undefined,
): boolean {
  const exception = details?.exception
  return (
    exception?.className === 'EvalError' &&
    /possible side-effect/i.test(exception.description ?? '')
  )
}

/**
 * Says whether an evaluation threw V8's undeclared-name error for the first name of the path it evaluated, which proves that the paused frame does not hold that name.
 *
 * Why: only this error tells a name the frame lacks (an import webpack renamed, an outer name a callback does not use) from a binding before its initialization, a `TypeError` of a member read or a value that is in scope but unbounded. Called by {@link pathInScopeOf} for a compiled import's source name and by {@link failureCauseOf} for each unavailable evaluation.
 * @param details - The `exceptionDetails` of a `Debugger.evaluateOnCallFrame` answer, if any.
 * @param evaluatedPath - The path or name the evaluation read; only its first name is compared.
 * @returns
 * - `true` for a `ReferenceError` whose description starts with `ReferenceError: <first name> is not defined`
 * - `false` for no exception, another class, another name or another `ReferenceError` message
 * @example isUndeclaredFirstName({ exceptionId: 1, text: 'Uncaught', lineNumber: 0, columnNumber: 0, exception: { type: 'object', className: 'ReferenceError', description: 'ReferenceError: revenue is not defined' } }, 'revenue.length') // => true
 * @example isUndeclaredFirstName({ exceptionId: 1, text: 'Uncaught', lineNumber: 0, columnNumber: 0, exception: { type: 'object', className: 'TypeError', description: "TypeError: Cannot read properties of null (reading 'email')" } }, 'user.email') // => false
 */
function isUndeclaredFirstName(
  details: Protocol.Runtime.ExceptionDetails | undefined,
  evaluatedPath: string,
): boolean {
  const exception = details?.exception
  const firstName = FIRST_NAME.exec(evaluatedPath)?.[0]
  return (
    firstName !== undefined &&
    exception?.className === 'ReferenceError' &&
    (exception.description ?? '').startsWith(
      `ReferenceError: ${firstName} is not defined`,
    )
  )
}

/**
 * Words the failure of a required inspection that came back unavailable.
 *
 * Why: the chat needs the cause to recover the run: a getter the debugger refused as a possible side effect (such as a fetch Response's status), a binding the stop's own line declares, or a name the paused frame does not define, which a stop inside a callback whose code does not use that outer name causes ({@link CALLBACK_SCOPE_HELP}). Any other unavailability (a value that is in scope but unbounded, a member read that threw) names no cause. Called by {@link ConfiguredBrowserRun} when a stop's required inspection is in the facts' unavailable list.
 *
 * @param missing - The required inspection that is unavailable.
 * @param sideEffectRefused - The inspections (`<mode>:<path>`) V8 refused as a possible side effect at this stop, from {@link inspectConfiguredValues}.
 * @param hint - The self-declared-binding hint for the stop's line (empty or beginning with a space); when set, it explains the refusal better than the getter text and is appended to the plain message.
 * @param notDefinedInFrame - The inspections (`<mode>:<path>`) whose first name V8 answered as not defined in the paused frame at this stop, from {@link inspectConfiguredValues}.
 * @returns
 * - the getter text when V8 refused the inspection as a possible side effect and there is no hint
 * - the plain message followed by the hint when there is a hint
 * - the plain message followed by one space and {@link CALLBACK_SCOPE_HELP} when the paused frame does not define the inspection's first name
 * - otherwise the plain message
 * @example requiredInspectionFailureMessage({ mode: 'value', path: 'response.status' }, ['value:response.status'], '', []) // => 'Required inspection value:response.status is unavailable: Codebook reads values without side effects, …'
 * @example requiredInspectionFailureMessage({ mode: 'value', path: 'revenue.length' }, [], '', ['value:revenue.length']) // => 'Required inspection value:revenue.length is unavailable; captured facts remain readable. A stop inside a callback …'
 * @example requiredInspectionFailureMessage({ mode: 'value', path: 'user.email' }, [], '', []) // => 'Required inspection value:user.email is unavailable; captured facts remain readable.'
 */
export function requiredInspectionFailureMessage(
  missing: { mode: string; path: string },
  sideEffectRefused: readonly string[],
  hint: string,
  notDefinedInFrame: readonly string[],
): string {
  const label = `${missing.mode}:${missing.path}`
  const rejected = sideEffectRefused.includes(label)
  // A binding the stop's own line declares is refused the same way, and its hint explains it better.
  if (rejected && hint === '')
    return `Required inspection ${label} is unavailable: Codebook reads values without side effects, and reading it runs a getter (an accessor property, such as a fetch Response's status or a Map's size), which the debugger refused. Declare it as an optional inspection (required: false) or choose a value the code holds in a variable or a plain property, then start one new run; the getter's value can be read in the native debugger state of this observation. Captured facts remain readable.`
  // The hint names its own cause, so it is not followed by the callback-scope sentence.
  if (hint !== '')
    return `Required inspection ${label} is unavailable; captured facts remain readable.${hint}`
  // Only a name the paused frame does not define can lie outside the scopes of a callback the stop is in.
  if (notDefinedInFrame.includes(label))
    return `Required inspection ${label} is unavailable; captured facts remain readable. ${CALLBACK_SCOPE_HELP}`
  // An in-scope value that is unbounded or a member read that threw: no cause Codebook can name.
  return `Required inspection ${label} is unavailable; captured facts remain readable.`
}
