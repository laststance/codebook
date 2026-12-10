import { expandLearnerSecretForms } from './expandLearnerSecretForms'

/**
 * Says whether a numeric or boolean fact matches a learner secret or one of its encoded forms.
 * Why it exists: an application can parse a learner secret to a number or boolean, and single-pass substring masking would falsely mask a number covered by two overlapping secrets while missing form-encoded numbers (`1e 21` -> `1e+21`). Called at capture ({@link maskStoredFact}), citation, first-write checks and MCP resource projection.
 * @param fact - The numeric or boolean fact value.
 * @param secrets - The raw learner secrets.
 * @returns
 * - `true` when `String(fact)` is an exact member of {@link expandLearnerSecretForms} for `secrets`
 * - `false` when `secrets` is empty or no expanded form equals `String(fact)`
 * @example
 * isExactSecretScalar(1e21, new Set(['1e 21'])) // => true
 * isExactSecretScalar(123456789, new Set(['123456', '456789'])) // => false
 */
export function isExactSecretScalar(
  fact: number | boolean,
  secrets: ReadonlySet<string>,
): boolean {
  if (secrets.size === 0) return false
  return expandLearnerSecretForms(secrets, false).has(String(fact))
}
