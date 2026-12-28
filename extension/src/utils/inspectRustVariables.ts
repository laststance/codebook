import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  NODE_TEST_FACT_PATH_LIMIT_CHARS,
  NODE_TEST_FACT_TYPE_LIMIT_CHARS,
  REDACTION_MASK,
  REPOSITORY_LITERAL_LIMIT_CHARS,
} from '../constants'
import type { OneBasedLine } from '../domainTypes'
import type { RepositoryInspection } from '../repositoryConfigSchemas'

import { findRustSecretSiblingIndexes } from './findRustSecretSiblingIndexes'
import { findShadowingVariable } from './findShadowingVariable'
import { formatRustTextForChat } from './formatRustTextForChat'
import type { NodeTestFact } from './inspectNodeTestVariables'
import { plainLldbName } from './plainLldbName'
import { redactInspectedDisplay } from './redactInspectedValue'
import { rustSummaryPairsSecretName } from './rustSummaryPairsSecretName'
import { saysNoValue } from './saysNoValue'

/** Explicit allowlist of LLDB DAP scope names permitted for Rust local inspection; Globals, Registers, Statics, and unknown scopes are never read. */
const ALLOWED_RUST_SCOPE_NAMES = new Set(['locals', 'local', 'arguments'])

/** Callback requesting DAP `variables` children for one `variablesReference`. */
type RustVariablesRequester = (
  variablesReference: number,
) => Promise<DebugProtocol.Variable[]>

/**
 * Checks whether a DAP scope is an allowed Rust local or argument scope.
 *
 * Why it exists: LLDB exposes `Globals`, `Registers`, and potentially custom or unknown scopes that must never leak into Rust explanations.
 * Called by {@link inspectRustVariables}.
 */
function isAllowedRustScope(scope: DebugProtocol.Scope): boolean {
  return ALLOWED_RUST_SCOPE_NAMES.has(scope.name.trim().toLowerCase())
}

/** Caches DAP `variables` lookups per pause pass so shared parent structs are read once. */
function cachedVariablesReader(
  requestVariables: RustVariablesRequester,
  signal: AbortSignal,
): RustVariablesRequester {
  const cache = new Map<number, Promise<DebugProtocol.Variable[]>>()
  return (reference) => {
    signal.throwIfAborted()
    if (!Number.isSafeInteger(reference) || reference <= 0)
      return Promise.resolve([])
    const existing = cache.get(reference)
    if (existing) return existing
    const reading = requestVariables(reference)
    cache.set(reference, reading)
    reading.catch(() => cache.delete(reference))
    return reading
  }
}

/** Finds the one variable of a name in a list and checks whether a sibling marks it as a secret (`{ name: 'API_KEY', value: '...' }`, or a tuple field beside one that holds a secret name: {@link findRustSecretSiblingIndexes}). Of two bindings of one name the one the stopped line reads is found ({@link findShadowingVariable}), and without a line, or when their declarations do not tell, neither. */
function findVariableWithSiblingMask(
  variables: readonly DebugProtocol.Variable[],
  name: string,
  stop?: { line: OneBasedLine; path: string },
): { variable: DebugProtocol.Variable; siblingSecret: boolean } | undefined {
  const isNamed = (candidate: DebugProtocol.Variable) => candidate.name === name
  const first = variables.findIndex(isNamed)
  // Two entries of the very same name do not say which binding the line reads.
  if (first !== variables.findLastIndex(isNamed)) return undefined
  const index =
    first === -1 && stop ? findShadowingVariable(variables, name, stop) : first
  const secretIndexes = findRustSecretSiblingIndexes(variables)
  const variable = variables[index]
  if (!variable) return undefined
  return { variable, siblingSecret: secretIndexes.has(index) }
}

/** What the walk of one declared path reached: the path's own variable, with whether a sibling names it a secret, or a point below a value a sibling names secret, where nothing of the path was read. */
type WalkedRustPath =
  | {
      kind: 'variable'
      variable: DebugProtocol.Variable
      siblingSecret: boolean
    }
  | { kind: 'below-secret' }

/** Walks one declared dot-separated path (`order.customer`) through allowlisted Rust local scopes without calling DAP `evaluate`; it stops at a value a sibling names secret and never reads that value's children. */
async function walkRustPath(
  read: RustVariablesRequester,
  scopes: readonly DebugProtocol.Scope[],
  path: string,
  stop: { line: OneBasedLine; path: string } | undefined,
): Promise<WalkedRustPath | undefined> {
  const [root = '', ...segments] = path.split('.')
  let current:
    { variable: DebugProtocol.Variable; siblingSecret: boolean } | undefined
  for (const scope of scopes) {
    const variables = await read(scope.variablesReference)
    // The first scope that lists the name is the one read; a name it lists twice is read nowhere else.
    if (variables.some(({ name }) => plainLldbName(name).name === root)) {
      current = findVariableWithSiblingMask(variables, root, stop)
      break
    }
  }
  if (!current) return undefined
  for (const segment of segments) {
    // Never expand children of a sibling-secret variable.
    if (current.siblingSecret) return { kind: 'below-secret' }
    const children = await read(current.variable.variablesReference)
    const next = findVariableWithSiblingMask(children, segment)
    if (!next) return undefined
    current = next
  }
  return { kind: 'variable', ...current }
}

/**
 * Turns one walked variable into its fact, its display as the chat receives it: the value or type masked, then its private folders hidden and its backslashes and control characters escaped ({@link formatRustTextForChat}), the type kept when short enough.
 * Called by {@link inspectRustVariables} for each declared inspection.
 * @param inspection - The declared path and mode.
 * @param walked - What the walk reached: the path's variable and whether a sibling names it a secret, or a point below a secret value.
 * @param hideRoots - Hides the window's private folders in the display.
 * @returns The fact, or `undefined` when the path reached nothing, nothing displayable, or a display (as shown) or path over its limit. Below a secret value a value reads the mask with no type, and a type reads `undefined` (unavailable): the secret value's own type is no type of the declared path.
 * @example factOf({ path: 'typo', mode: 'value', required: true }, { kind: 'variable', variable: { name: 'typo', value: '"lenght"', type: '&str', variablesReference: 0 }, siblingSecret: false }, (text) => text) // => { path: 'typo', mode: 'value', display: '"lenght"', type: '&str' }
 */
function factOf(
  inspection: RepositoryInspection,
  walked: WalkedRustPath | undefined,
  hideRoots: (text: string) => string,
): NodeTestFact | undefined {
  if (walked?.kind === 'below-secret') return belowSecretFactOf(inspection)
  const match = walked
  const rawDisplay =
    inspection.mode === 'type' ? match?.variable.type : match?.variable.value
  if (!match || rawDisplay === undefined) return undefined
  // Masked first, on the value as the debugger read it; the limit then applies to the display the chat receives.
  const display = rustDisplayOf(
    inspection,
    match.siblingSecret,
    rawDisplay,
    hideRoots,
  )
  if (
    !display ||
    display.length > REPOSITORY_LITERAL_LIMIT_CHARS ||
    inspection.path.length > NODE_TEST_FACT_PATH_LIMIT_CHARS
  )
    return undefined
  return {
    path: inspection.path,
    mode: inspection.mode,
    display,
    ...keptTypeOf(match.variable.type),
  }
}

/**
 * Gives the fact of a declared path below a value a sibling names secret, where nothing of the path was read: a value reads the mask with no type, a type reads nothing (unavailable), since the secret value's own type is no type of the path.
 * Called by {@link factOf}.
 * @param inspection - The declared path and mode.
 * @returns The masked value fact, or `undefined` for a type inspection or a path over its limit.
 * @example belowSecretFactOf({ path: 'entry.value.raw', mode: 'value', required: true }) // => { path: 'entry.value.raw', mode: 'value', display: '[masked]' }
 */
function belowSecretFactOf(
  inspection: RepositoryInspection,
): NodeTestFact | undefined {
  return inspection.mode === 'value' &&
    inspection.path.length <= NODE_TEST_FACT_PATH_LIMIT_CHARS
    ? { path: inspection.path, mode: 'value', display: REDACTION_MASK }
    : undefined
}

/**
 * Gives the text a Rust value or type reads as wherever Codebook shows or records it: masked on the whole text as the debugger read it (the mask for a value a sibling names secret or whose summary pairs a secret name with another element, else by its path and shape), then the window's private folders hidden and its backslashes and control characters escaped ({@link formatRustTextForChat}); nothing is cut.
 * Why it is exported: a value in a stop's facts and the same value in its replay snapshot must be one text, and a value the facts mask must be masked in the snapshot by construction, so both use this one function.
 * Called by {@link factOf} for each declared inspection and by {@link buildRustStopSnapshot} for each recorded local and field.
 * @param inspection - The value's path from a local of the stopped frame (`module.path`) and whether its value or its type is shown.
 * @param siblingSecret - Whether a sibling of the variable names it a secret.
 * @param rawDisplay - The debugger's value or type, by the mode.
 * @param hideRoots - Hides the window's private folders in the display.
 * @returns The display; a type is never masked by a sibling.
 * @example
 * rustDisplayOf({ path: 'pair.value', mode: 'value' }, true, '"hunter2"', (text) => text) // => '[masked]'
 * rustDisplayOf({ path: 'pair', mode: 'value' }, false, '("password", "hunter2")', (text) => text) // => '[masked]'
 * rustDisplayOf({ path: 'typo', mode: 'value' }, false, '"len\nght"', (text) => text) // => '"len\\nght"'
 */
export function rustDisplayOf(
  inspection: Pick<RepositoryInspection, 'mode' | 'path'>,
  siblingSecret: boolean,
  rawDisplay: string,
  hideRoots: (text: string) => string,
): string {
  return formatRustTextForChat(
    redactedDisplayOf(inspection, siblingSecret, rawDisplay),
    hideRoots,
  )
}

/**
 * Gives the display a Rust fact may show: the mask for a value a sibling names secret or whose summary pairs a quoted secret name with another element ({@link rustSummaryPairsSecretName}), else the display redacted by its path and shape.
 * Called by {@link rustDisplayOf}.
 * @param inspection - The declared path and mode.
 * @param siblingSecret - Whether a sibling of the variable names it a secret.
 * @param rawDisplay - The debugger's value or type, by the inspection's mode.
 * @returns The display to keep; a type is never masked by a sibling or a pair.
 * @example
 * redactedDisplayOf({ path: 'pair.value', mode: 'value', required: true }, true, '"hunter2"') // => REDACTION_MASK
 * redactedDisplayOf({ path: 'pair', mode: 'value', required: true }, false, '("password", "hunter2")') // => REDACTION_MASK
 */
function redactedDisplayOf(
  inspection: Pick<RepositoryInspection, 'mode' | 'path'>,
  siblingSecret: boolean,
  rawDisplay: string,
): string {
  // A summary is judged whole, as the debugger gave it, before anything else reads it.
  return inspection.mode === 'value' &&
    !saysNoValue(rawDisplay) &&
    (siblingSecret || rustSummaryPairsSecretName(rawDisplay))
    ? REDACTION_MASK
    : redactInspectedDisplay(
        { mode: inspection.mode, path: inspection.path },
        rawDisplay,
      )
}

/**
 * Keeps a debugger type name on a fact only when it fits the saved fact's limit; an oversized type name is supplementary and left out.
 * Called by {@link factOf}.
 * @param type - The variable's debugger type, if the debugger gave one.
 * @returns `{ type }` within {@link NODE_TEST_FACT_TYPE_LIMIT_CHARS}, else an empty object to spread.
 * @example keptTypeOf('&str') // => { type: '&str' }
 */
function keptTypeOf(type: string | undefined): { type?: string } {
  return type !== undefined && type.length <= NODE_TEST_FACT_TYPE_LIMIT_CHARS
    ? { type }
    : {}
}

/**
 * Reads declared variable paths at a Rust LLDB stop strictly through allowlisted local/argument DAP scopes, redacting secret names, credential shapes, and secret-sibling entries before returning.
 *
 * Why it exists: `inspectNodeTestVariables` embeds JavaScript module-import, Proxy `[[Target]]`, and lazy-getter semantics and only filters `global` scopes, whereas Rust LLDB needs a clean allowlist (`Locals`, `Local`, `Arguments`) that excludes `Globals`, `Registers`, and unknown scopes without altering Node behavior.
 * Called by {@link VscodeRustLldbDebugger} at each verified Rust stop.
 *
 * @param requestVariables - Requests DAP `variables` children for one `variablesReference`.
 * @param scopes - DAP scopes returned for the verified top frame.
 * @param inspections - Declared paths and modes (`value` or `type`) from the run configuration.
 * @param signal - Aborts reads immediately when the pause resumes or the run stops.
 * @param hideRoots - Hides the window's private folders in each display, before its control characters are escaped (the run's own hider, which the debugger hands on); without it a display keeps them.
 * @param isUnreadable - Says whether a value's text is the debugger's word that it could not read the value ({@link isLldbErrorValue}); such an inspection is unavailable. Without it every text counts as the value.
 * @param stop - The stopped line and its file, which decide between two bindings of one name; without it such a name is unavailable.
 * @returns Captured redacted facts, each display with its private folders hidden and its backslashes and control characters written as Rust escapes them, and any required inspections (`<mode>:<path>`) that were unavailable.
 *
 * @example
 * ```ts
 * await inspectRustVariables(readVars, scopes, [{ path: 'order.customer', mode: 'value', required: true }], signal, hideRoots)
 * // => { facts: [{ path: 'order.customer', mode: 'value', display: '"Ada"', type: 'alloc::string::String' }], unavailable: [] }
 * ```
 */
export async function inspectRustVariables(
  requestVariables: RustVariablesRequester,
  scopes: readonly DebugProtocol.Scope[],
  inspections: readonly RepositoryInspection[],
  signal: AbortSignal,
  hideRoots: (text: string) => string = (text) => text,
  isUnreadable: (value: string) => boolean = () => false,
  stop?: { line: OneBasedLine; path: string },
): Promise<{ facts: NodeTestFact[]; unavailable: string[] }> {
  const allowedScopes = scopes.filter(isAllowedRustScope)
  const read = cachedVariablesReader(requestVariables, signal)
  const facts: NodeTestFact[] = []
  const unavailable: string[] = []
  for (const inspection of inspections) {
    signal.throwIfAborted()
    const match = await walkRustPath(read, allowedScopes, inspection.path, stop)
    const isMissing =
      inspection.mode === 'value' &&
      match?.kind === 'variable' &&
      isUnreadable(match.variable.value)
    const fact = isMissing ? undefined : factOf(inspection, match, hideRoots)
    if (fact) facts.push(fact)
    // A required inspection the frame cannot read is reported; an optional one is left out.
    else if (inspection.required)
      unavailable.push(`${inspection.mode}:${inspection.path}`)
  }
  signal.throwIfAborted()
  return { facts, unavailable }
}
