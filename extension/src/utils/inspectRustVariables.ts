import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  NODE_TEST_FACT_PATH_LIMIT_CHARS,
  NODE_TEST_FACT_TYPE_LIMIT_CHARS,
  REDACTION_MASK,
  REPOSITORY_LITERAL_LIMIT_CHARS,
} from '../constants'
import type { RepositoryInspection } from '../repositoryConfigSchemas'

import type { NodeTestFact } from './inspectNodeTestVariables'
import { redactInspectedValue } from './redactInspectedValue'
import { findSecretSiblingIndexes } from './secretShapes'

/** Explicit allowlist of LLDB DAP scope names permitted for Rust local inspection; Globals, Registers, Statics, and unknown scopes are never read. */
const ALLOWED_RUST_SCOPE_NAMES = new Set(['locals', 'local', 'arguments'])

/** Callback requesting DAP `variables` children for one `variablesReference`. */
export type RustVariablesRequester = (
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

/** Finds a variable in a list and checks whether a sibling marks it as a secret (e.g. `{ name: 'API_KEY', value: '...' }`). */
function findVariableWithSiblingMask(
  variables: readonly DebugProtocol.Variable[],
  name: string,
): { variable: DebugProtocol.Variable; siblingSecret: boolean } | undefined {
  const index = variables.findIndex((candidate) => candidate.name === name)
  if (index === -1) return undefined
  const secretIndexes = findSecretSiblingIndexes(variables)
  const variable = variables[index]
  if (!variable) return undefined
  return { variable, siblingSecret: secretIndexes.has(index) }
}

/** Walks one declared dot-separated path (`order.customer`) through allowlisted Rust local scopes without calling DAP `evaluate`. */
async function walkRustPath(
  read: RustVariablesRequester,
  scopes: readonly DebugProtocol.Scope[],
  path: string,
): Promise<
  { variable: DebugProtocol.Variable; siblingSecret: boolean } | undefined
> {
  const [root = '', ...segments] = path.split('.')
  let current:
    { variable: DebugProtocol.Variable; siblingSecret: boolean } | undefined
  for (const scope of scopes) {
    const found = findVariableWithSiblingMask(
      await read(scope.variablesReference),
      root,
    )
    if (found) {
      current = found
      break
    }
  }
  if (!current) return undefined
  for (const segment of segments) {
    // Never expand children of a sibling-secret variable.
    if (current.siblingSecret)
      return { variable: current.variable, siblingSecret: true }
    const children = await read(current.variable.variablesReference)
    const next = findVariableWithSiblingMask(children, segment)
    if (!next) return undefined
    current = next
  }
  return current
}

/**
 * Turns one walked variable into its fact: the redacted value or type, the type kept when short enough.
 * Called by {@link inspectRustVariables} for each declared inspection.
 * @param inspection - The declared path and mode.
 * @param match - The variable the path reached, and whether a sibling names it a secret.
 * @returns The fact, or `undefined` when the path reached nothing, nothing displayable, or a display or path over its limit.
 * @example factOf({ path: 'typo', mode: 'value', required: true }, { variable: { name: 'typo', value: '"lenght"', type: '&str', variablesReference: 0 }, siblingSecret: false }) // => { path: 'typo', mode: 'value', display: '"lenght"', type: '&str' }
 */
function factOf(
  inspection: RepositoryInspection,
  match:
    { variable: DebugProtocol.Variable; siblingSecret: boolean } | undefined,
): NodeTestFact | undefined {
  const rawDisplay =
    inspection.mode === 'type' ? match?.variable.type : match?.variable.value
  if (!match || rawDisplay === undefined) return undefined
  const display =
    match.siblingSecret && inspection.mode === 'value'
      ? REDACTION_MASK
      : redactInspectedValue(
          { mode: inspection.mode, path: inspection.path },
          rawDisplay,
        )
  if (
    !display ||
    display.length > REPOSITORY_LITERAL_LIMIT_CHARS ||
    inspection.path.length > NODE_TEST_FACT_PATH_LIMIT_CHARS
  )
    return undefined
  const { type } = match.variable
  return {
    path: inspection.path,
    mode: inspection.mode,
    display,
    ...(type !== undefined && type.length <= NODE_TEST_FACT_TYPE_LIMIT_CHARS
      ? { type }
      : {}),
  }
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
 * @returns Captured redacted facts and any required inspections (`<mode>:<path>`) that were unavailable.
 *
 * @example
 * ```ts
 * await inspectRustVariables(readVars, scopes, [{ path: 'order.customer', mode: 'value', required: true }], signal)
 * // => { facts: [{ path: 'order.customer', mode: 'value', display: '"Ada"', type: 'alloc::string::String' }], unavailable: [] }
 * ```
 */
export async function inspectRustVariables(
  requestVariables: RustVariablesRequester,
  scopes: readonly DebugProtocol.Scope[],
  inspections: readonly RepositoryInspection[],
  signal: AbortSignal,
): Promise<{ facts: NodeTestFact[]; unavailable: string[] }> {
  const allowedScopes = scopes.filter(isAllowedRustScope)
  const read = cachedVariablesReader(requestVariables, signal)
  const facts: NodeTestFact[] = []
  const unavailable: string[] = []
  for (const inspection of inspections) {
    signal.throwIfAborted()
    const match = await walkRustPath(read, allowedScopes, inspection.path)
    const fact = factOf(inspection, match)
    if (fact) facts.push(fact)
    // A required inspection the frame cannot read is reported; an optional one is left out.
    else if (inspection.required)
      unavailable.push(`${inspection.mode}:${inspection.path}`)
  }
  signal.throwIfAborted()
  return { facts, unavailable }
}
