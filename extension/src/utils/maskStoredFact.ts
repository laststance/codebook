import {
  configuredFactValueSchema,
  type ConfiguredObservation,
} from '../configuredStudySchemas'
import { REDACTION_MASK } from '../constants'

import { isExactSecretScalar } from './isExactSecretScalar'
import { maskLearnerSecretText } from './maskLearnerSecretText'

/** Says whether a numeric or boolean fact matches either a non-learner env mask or an active learner secret scalar. */
function isSecretScalarFact(
  fact: number | boolean,
  maskKnownText: (text: string) => string,
  learnerSecrets?: ReadonlySet<string>,
): boolean {
  if (maskKnownText(String(fact)) === REDACTION_MASK) return true
  return Boolean(
    learnerSecrets &&
    learnerSecrets.size > 0 &&
    isExactSecretScalar(fact, learnerSecrets),
  )
}

/** Says whether a `{ type }` marker's type word matches an active learner secret. */
function isSecretTypeMarker(
  fact: { type: string },
  learnerSecrets?: ReadonlySet<string>,
): boolean {
  return Boolean(
    learnerSecrets &&
    learnerSecrets.size > 0 &&
    maskLearnerSecretText(fact.type, learnerSecrets) !== fact.type,
  )
}

/**
 * Masks one fact: a string by both non-learner env values and learner secrets, a `{ type }` marker when a learner secret matches its type word, and a number or boolean whose string form equals either a non-learner env value or an expanded learner secret.
 *
 * Why it exists: an app may convert a secret with `Number(value)` or parse it to `true`/`false`, and an inspected number or boolean is not a string the text mask reaches. Checking non-learner env values through `maskKnownText` OR exact membership in {@link expandLearnerSecretForms} catches both env scalars (`12345678`) and form-encoded learner secrets (`1e 21` -> `1e+21`) while rejecting overlapping-substring false positives (`123456` + `456789` against `123456789`).
 * @param fact - The fact after name and shape redaction.
 * @param maskKnownText - Masks non-learner known env values in a text.
 * @param learnerSecrets - Active learner secrets checked separately from `maskKnownText`.
 * @returns The masked text, {@link REDACTION_MASK} for a matching scalar or `{ type }` marker, or the fact unchanged.
 */
function maskFactValue(
  fact: ConfiguredObservation['values'][string],
  maskKnownText: (text: string) => string,
  learnerSecrets?: ReadonlySet<string>,
): ConfiguredObservation['values'][string] {
  if (typeof fact === 'string') {
    const envMasked = maskKnownText(fact)
    return learnerSecrets?.size
      ? maskLearnerSecretText(envMasked, learnerSecrets)
      : envMasked
  }
  if (typeof fact === 'number' || typeof fact === 'boolean')
    return isSecretScalarFact(fact, maskKnownText, learnerSecrets)
      ? REDACTION_MASK
      : fact
  if (fact !== null && isSecretTypeMarker(fact, learnerSecrets))
    return REDACTION_MASK
  return fact
}

/**
 * Masks known env values and active learner secrets in one captured fact and keeps it only while it still fits the stored bound.
 *
 * Why it exists: a mask can be longer than the value it hides, so a text near the bound could grow past it and fail the saved observation's schema. Called by {@link inspectConfiguredValues} for each available fact.
 *
 * @param fact - The fact after name and shape redaction.
 * @param maskKnownText - Masks non-learner env values (frontend launcher and API server `.env` values); the identity for a run without such values.
 * @param learnerSecrets - Optional active learner secrets checked with exact expanded scalar membership and single-pass text masking.
 * @returns
 * - The fact, masked, when it still fits {@link configuredFactValueSchema}
 * - `undefined` when a masked string grew past the stored bound (a fact itself is never `undefined`)
 * @example
 * maskStoredFact('token abcdef', (text) => text.replaceAll('abcdef', '[masked]')) // => 'token [masked]'
 * maskStoredFact(1e21, (text) => text, new Set(['1e 21'])) // => '[masked]'
 */
export function maskStoredFact(
  fact: ConfiguredObservation['values'][string],
  maskKnownText: (text: string) => string,
  learnerSecrets?: ReadonlySet<string>,
): ConfiguredObservation['values'][string] | undefined {
  const masked = maskFactValue(fact, maskKnownText, learnerSecrets)
  return configuredFactValueSchema.safeParse(masked).success
    ? masked
    : undefined
}
