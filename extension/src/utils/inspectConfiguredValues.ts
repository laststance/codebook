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
import type { RenamedVariable } from './renamedVariableReader'
import { reportedPropertyExpression } from './reportedPropertyExpression'

/** Reason stored for a declared inspection whose evaluation threw (V8's side-effect refusal included); kept byte-for-byte, because saved studies carry it. */
const INSPECTION_REJECTED_REASON =
  'Evaluation unavailable or rejected for possible side effects.'

/** Reason stored for a declared inspection that evaluated without a bounded primitive at the exact frame. */
const INSPECTION_UNBOUNDED_REASON =
  'No bounded primitive value is available at this exact frame.'

/** Reason stored for a declared inspection whose name the compiler gave another variable, when the source map and the paused frame do not prove which one is meant ({@link renamedVariableReader}). */
const INSPECTION_RENAMED_REASON =
  'The compiler renamed a variable of this name, and nothing proves which variable stands for it at this exact frame, so none was read.'

/** Reason stored for a declared inspection of an import whose compiled name the module that ran does not tell ({@link compiledNameReader}): its plain name could be another variable of the page. */
const INSPECTION_UNKNOWN_IMPORT_REASON =
  'The bundler gave this import another name, and the code that ran does not tell which one it has at this exact frame, so nothing was read.'

/** The first name of an evaluated path: `revenue` of `revenue.length`, or the module object of a compiled import path. */
const FIRST_NAME = /^[A-Za-z_$][\w$]*/

/** How the compiled code names what an inspected path begins with: the variable the source map proves ({@link renamedVariableReader}), or an import's member of its module object, read only when the pause lacks the source's own name ({@link webpackImportPathOf}). */
type CompiledName =
  | RenamedVariable
  | { kind: 'unknown-import' }
  | { name: string; compiledPath: string }

/** Evaluates one expression on the paused call frame, as `Debugger.evaluateOnCallFrame` does. */
type EvaluateOnCallFrame = (
  parameters: Protocol.Debugger.EvaluateOnCallFrameRequest,
) => Promise<Protocol.Debugger.EvaluateOnCallFrameResponse>

/** A cause of an unavailable inspection that a required inspection's failure names ({@link requiredInspectionReason}): a getter V8 refused as a possible side effect, or a first name the paused frame does not define. */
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

/** Captures declared bounded facts for {@link ConfiguredBrowserRun}; an object or function is captured as its `{ type }` marker, because its members are not bounded, and explicit unavailability preserves other facts. Beside the facts it lists, only when not empty, the inspections read as the property a proxy reports (`reportedByProxy`, by index), the inspections V8 refused as a possible side effect (`sideEffectRefused`) and those whose first name the paused frame does not define (`notDefinedInFrame`); the last two only word why a required value is missing ({@link requiredInspectionReason}). @param maskKnownText - Masks the values a Vite run learned from its env files in a captured string; the identity for a run without such values. @param compiledNameOf - Says how the compiled code names what a path begins with, when it is not the source's name; the fact keeps the declared path, and a path whose variable is not certain is unavailable and never read. @example await inspectConfiguredValues(evaluate, callFrameId, configuration.inspections, assertCurrent) */
export async function inspectConfiguredValues(
  evaluate: EvaluateOnCallFrame,
  callFrameId: string,
  inspections: RepositoryConfiguration['inspections'],
  assertCurrent: () => void,
  maskKnownText: (text: string) => string = (text) => text,
  compiledNameOf: (path: string) => CompiledName | undefined = () => undefined,
  learnerSecrets?: ReadonlySet<string>,
) {
  const values: ConfiguredObservation['values'] = {},
    unavailableValues: ConfiguredObservation['unavailableValues'] = [],
    reportedByProxy: number[] = [],
    failureCauses: Record<FailureCause, string[]> = {
      sideEffectRefused: [],
      notDefinedInFrame: [],
    }
  for (const [index, inspection] of inspections.entries()) {
    assertCurrent()
    const path = `${inspection.mode}:${inspection.path}`
    const compiled = compiledNameOf(inspection.path)
    const evaluatedPath = await pathInScopeOf(
      evaluate,
      callFrameId,
      inspection.path,
      compiled,
    )
    assertCurrent()
    if (evaluatedPath === undefined) {
      unavailableValues.push({ path, reason: unreadNameReasonOf(compiled) })
      continue
    }
    const { response, bounded, isReported } = await readInspection(
      evaluate,
      callFrameId,
      inspection,
      evaluatedPath,
      assertCurrent,
    )
    // Known env-file values and active learner secrets are masked by value, beside the name and shape redaction.
    const stored =
      bounded &&
      maskCapturedInspection(
        inspection,
        bounded.value,
        maskKnownText,
        learnerSecrets,
      )
    if (stored !== undefined) {
      values[path] = stored
      if (isReported) reportedByProxy.push(index)
      continue
    }
    unavailableValues.push({
      path,
      reason: unavailableReasonOf(bounded !== undefined, response),
    })
    // A refused getter or a name the frame lacks is listed for the wording of a missing required value; any other unavailability is listed nowhere.
    const cause = failureCauseOf(response.exceptionDetails, evaluatedPath)
    if (cause && !bounded) failureCauses[cause].push(path)
  }
  const { sideEffectRefused, notDefinedInFrame } = failureCauses
  return {
    values,
    unavailableValues,
    ...(reportedByProxy.length ? { reportedByProxy } : {}),
    ...(sideEffectRefused.length ? { sideEffectRefused } : {}),
    ...(notDefinedInFrame.length ? { notDefinedInFrame } : {}),
  }
}

/** Gives the reason stored for a name that was not read, since nothing proves what it stands for. Called by {@link inspectConfiguredValues}. @example unreadNameReasonOf({ kind: 'uncertain' }) // => 'The compiler renamed a variable of this name, …' */
const unreadNameReasonOf = (compiled: CompiledName | undefined): string =>
  compiled !== undefined &&
  'kind' in compiled &&
  compiled.kind === 'unknown-import'
    ? INSPECTION_UNKNOWN_IMPORT_REASON
    : INSPECTION_RENAMED_REASON

/**
 * Gives the reason stored for an inspection without a value; called by {@link inspectConfiguredValues}.
 * @param wasRead - Whether a value was read and only its mask made it too long: a mask can be longer than the value it hides, and the study must still save.
 * @param response - The plain read's answer.
 * @returns The stored sentence.
 * @example unavailableReasonOf(false, { result: { type: 'object' } }) // => 'No bounded primitive value is available at this exact frame.'
 */
function unavailableReasonOf(
  wasRead: boolean,
  response: Protocol.Debugger.EvaluateOnCallFrameResponse,
): string {
  if (wasRead)
    return 'The value exceeds the stored bound once its secrets are masked.'
  return response.exceptionDetails
    ? INSPECTION_REJECTED_REASON
    : INSPECTION_UNBOUNDED_REASON
}

/**
 * Reads one inspection on the paused frame: the plain read first, then, when V8 refused a member as a possible side effect, the property the object reports for itself.
 * Called by {@link inspectConfiguredValues} for each inspection.
 * @param evaluate - Evaluates on the paused call frame.
 * @param callFrameId - The paused call frame.
 * @param inspection - The declared inspection.
 * @param evaluatedPath - The path to read (declared or compiled).
 * @param assertCurrent - Throws once the pause changed; asked after every answer.
 * @returns The plain read's answer, the bounded value if either read gave one, and whether a proxy reported it.
 * @example await readInspection(evaluate, 'frame-1', { mode: 'value', path: 'draft.length', required: true }, 'draft.length', () => {}) // => { response, bounded: { value: 4 }, isReported: true }
 */
async function readInspection(
  evaluate: EvaluateOnCallFrame,
  callFrameId: string,
  inspection: RepositoryConfiguration['inspections'][number],
  evaluatedPath: string,
  assertCurrent: () => void,
) {
  const read = async (expression: string) => {
    const answer = await evaluate({
      callFrameId,
      expression,
      returnByValue: true,
      throwOnSideEffect: true,
      timeout: REPOSITORY_INSPECTION_TIMEOUT_MS,
    })
    assertCurrent()
    return answer
  }
  // A type inspection passes the path through a function, so a name the frame does not define throws ReferenceError (unavailable, like a value inspection) instead of a bare `typeof` answering "undefined".
  // Tag actual undefined, objects and functions before serialization: an object's members are not bounded, so only a fresh marker crosses the transport and application lookalike tags never do.
  const response = await read(
    inspection.mode === 'type'
      ? `((value) => typeof value)(${evaluatedPath})`
      : `((value) => typeof value === 'undefined' ? { type: 'undefined' } : value === null || typeof value === 'boolean' || typeof value === 'number' && value - value === 0 || typeof value === 'string' && value.length <= ${REPOSITORY_LITERAL_LIMIT_CHARS} ? value : typeof value === 'object' || typeof value === 'function' ? { type: typeof value } : void 0)(${evaluatedPath})`,
  )
  const direct = boundedValueOf(response, inspection)
  // A refused read of a member may be a proxy's get trap: the proxy is asked for the property itself, which calls no getter.
  const mayReport =
    !direct &&
    evaluatedPath.includes('.') &&
    isSideEffectRefusal(response.exceptionDetails)
  if (!mayReport) return { response, bounded: direct, isReported: false }
  const reported = boundedValueOf(
    await read(reportedPropertyExpression(evaluatedPath, inspection.mode)),
    inspection,
  )
  return { response, bounded: reported, isReported: reported !== undefined }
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
 * Chooses the path to evaluate for a declared inspection: the declared one, the variable the source map proves to stand for it, or the compiler's name for an import binding the pause does not hold under its source name.
 *
 * Why: a variable the compiler renamed is read under its own name, because the source's name can be another variable's at the pause. An import's compiled name must be chosen before the inspection runs, and only when the source name is truly absent (a local of the same name wins); the probe is what proves the absence, because the evaluation itself would only report a thrown error. Called by {@link inspectConfiguredValues} for each inspection.
 * @param evaluate - Evaluates on the paused call frame.
 * @param callFrameId - The paused call frame.
 * @param declaredPath - The inspection path as declared.
 * @param compiled - How the compiled code names what the path begins with, if it is not the source's name.
 * @returns
 * - the path of the variable the source map proves
 * - the import's compiled path when the source name throws `ReferenceError: <name> is not defined` on the frame
 * - `undefined` when the name was given to another variable and nothing proves which one is meant
 * - the declared path otherwise
 * @example await pathInScopeOf(evaluate, 'frame-1', 'title.length', { kind: 'renamed', compiledPath: 'title2.length' }) // => 'title2.length'
 * @example await pathInScopeOf(evaluate, 'frame-1', 'format.name', { name: 'format', compiledPath: 'date_fns__WEBPACK_IMPORTED_MODULE_4__.format.name' }) // => 'date_fns__WEBPACK_IMPORTED_MODULE_4__.format.name'
 */
async function pathInScopeOf(
  evaluate: EvaluateOnCallFrame,
  callFrameId: string,
  declaredPath: string,
  compiled: CompiledName | undefined,
): Promise<string | undefined> {
  if (compiled === undefined) return declaredPath
  if ('kind' in compiled)
    return compiled.kind === 'renamed' ? compiled.compiledPath : undefined
  const probe = await evaluate({
    callFrameId,
    expression: `void ${compiled.name}`,
    returnByValue: true,
    throwOnSideEffect: true,
    timeout: REPOSITORY_INSPECTION_TIMEOUT_MS,
  })
  // Only V8's undeclared-name error proves the source name absent; a binding before its initialization throws another message.
  return isUndeclaredFirstName(probe.exceptionDetails, compiled.name)
    ? compiled.compiledPath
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
 * Why: only a side-effect refusal means the declared value is a getter or another call Codebook will not run, so only then is a proxy asked for the property itself and the value's absence explained by it. Called by {@link inspectConfiguredValues} and {@link failureCauseOf}.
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
 * Says why a required value is missing at a stop, for the stop's `unavailableValues` and the run's account of what it could not observe.
 *
 * Why: the stop stands with its other values, so the chat and the learner need the cause of the one that is missing: a getter or proxy the debugger refused as a possible side effect (such as a fetch Response's status, or a reactive store), a binding the stop's own line declares, or a name the paused frame does not define, which a stop inside a callback whose code does not use that outer name causes ({@link CALLBACK_SCOPE_HELP}). Any other unavailability (a value that is in scope but unbounded, a member read that threw) names no cause. Called by {@link ConfiguredBrowserRun} for each required inspection in a stop's unavailable list.
 *
 * @param missing - The required inspection that is unavailable.
 * @param sideEffectRefused - The inspections (`<mode>:<path>`) V8 refused as a possible side effect at this stop, from {@link inspectConfiguredValues}.
 * @param hint - The self-declared-binding hint for the stop's line (empty or beginning with a space); when set, it explains the refusal better than the getter text.
 * @param notDefinedInFrame - The inspections (`<mode>:<path>`) whose first name V8 answered as not defined in the paused frame at this stop, from {@link inspectConfiguredValues}.
 * @param stored - The reason {@link inspectConfiguredValues} stored for it; only the one of a renamed variable says more than this function does.
 * @returns
 * - the plain sentence followed by the stored reason when the compiler renamed a variable of the name and nothing proves which one is meant
 * - the getter text when V8 refused the inspection as a possible side effect and there is no hint
 * - the plain sentence followed by the hint when there is a hint
 * - the plain sentence followed by one space and {@link CALLBACK_SCOPE_HELP} when the paused frame does not define the inspection's first name
 * - otherwise the plain sentence
 * @example requiredInspectionReason({ mode: 'value', path: 'items.length' }, ['value:items.length'], '', []) // => 'Required inspection value:items.length could not be read: reading it runs code of the app …'
 * @example requiredInspectionReason({ mode: 'value', path: 'revenue.length' }, [], '', ['value:revenue.length']) // => 'Required inspection value:revenue.length could not be read at this stop. A stop inside a callback …'
 * @example requiredInspectionReason({ mode: 'value', path: 'user.email' }, [], '', []) // => 'Required inspection value:user.email could not be read at this stop.'
 */
export function requiredInspectionReason(
  missing: { mode: string; path: string },
  sideEffectRefused: readonly string[],
  hint: string,
  notDefinedInFrame: readonly string[],
  stored = '',
): string {
  const label = `${missing.mode}:${missing.path}`
  const plain = `Required inspection ${label} could not be read at this stop.`
  // Nothing was read, so no other cause can be known.
  if (
    stored === INSPECTION_RENAMED_REASON ||
    stored === INSPECTION_UNKNOWN_IMPORT_REASON
  )
    return `${plain} ${stored}`
  // A binding the stop's own line declares is refused the same way, and its hint explains it better.
  if (sideEffectRefused.includes(label) && hint === '')
    return `Required inspection ${label} could not be read: reading it runs code of the app (a getter, such as a fetch Response's status or a Map's size, or a proxy, such as a reactive store), which Codebook never runs. The native debugger state of this stop shows the object it belongs to.`
  // The hint names its own cause, so it is not followed by the callback-scope sentence.
  if (hint !== '') return `${plain}${hint}`
  // Only a name the paused frame does not define can lie outside the scopes of a callback the stop is in.
  return notDefinedInFrame.includes(label)
    ? `${plain} ${CALLBACK_SCOPE_HELP}`
    : plain
}
