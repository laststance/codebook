import type { ConfiguredObservation } from '../configuredStudySchemas'
import { REDACTION_MASK } from '../constants'
import type { RepositoryInspection } from '../repositoryConfigSchemas'

import { isSecretPath } from './isSecretPath'
import { maskFactString } from './maskFactString'
import { isNoValue, saysNoValue } from './saysNoValue'

/**
 * Applies the redaction contract to one inspected value before it is saved as a fact.
 * Why: a value under a secret-named step must never reach the chat or a saved history; called by {@link inspectConfiguredValues} for each available browser value and by {@link inspectNodeTestVariables} for each node-test display.
 * @param inspection - The declared inspection (its mode and path).
 * @param data - The captured value.
 * @returns
 * - a type inspection, `{ type }` markers and what holds nothing to hide (`null`, a boolean, an empty text): unchanged
 * - any other primitive under a secret-named step: {@link REDACTION_MASK}
 * - any other string: a Cookie-shaped or Authorization-shaped string whole, the secret query values of a URL, and the secret-named members and credential-shaped parts of a preview masked ({@link maskFactString})
 * @example
 * redactInspectedValue({ path: 'form.password', mode: 'value' }, 'hunter2') // => '[masked]'
 */
export function redactInspectedValue<
  Value extends ConfiguredObservation['values'][string],
>(
  inspection: Pick<RepositoryInspection, 'mode' | 'path'>,
  data: Value,
): Value | string {
  // A type name and an object marker are not secret values, and neither is a value that is missing or a plain yes or no.
  if (
    inspection.mode !== 'value' ||
    typeof data === 'object' ||
    isNoValue(data)
  )
    return data
  if (isSecretPath(inspection.path)) return REDACTION_MASK
  return typeof data === 'string' ? maskFactString(data) : data
}

/**
 * Applies {@link redactInspectedValue} to a value as a debugger writes it, where a missing value is a word of its own and every text stands in quotation marks.
 * Called by {@link inspectNodeTestVariables} and {@link inspectRustVariables} for each display.
 * @param inspection - The declared inspection (its mode and path).
 * @param display - The debugger's text for the value, or for its type.
 * @returns The display, masked where its path or its shape says that it holds a secret.
 * @example
 * redactInspectedDisplay({ path: 'token', mode: 'value' }, 'undefined') // => 'undefined'
 * redactInspectedDisplay({ path: 'token', mode: 'value' }, "'opaque-7'") // => '[masked]'
 */
export function redactInspectedDisplay(
  inspection: Pick<RepositoryInspection, 'mode' | 'path'>,
  display: string,
): string {
  return saysNoValue(display)
    ? display
    : redactInspectedValue(inspection, display)
}
