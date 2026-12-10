import { expandLearnerSecretForms } from './expandLearnerSecretForms'

/**
 * Says whether a numeric or boolean fact matches an exact entry of an already-expanded learner-secret set.
 * Why it exists: {@link isExactSecretScalar} checks exact membership in {@link expandLearnerSecretForms} so a form-encoded secret such as `1e 21` (`1e+21`) masks `1e21` while overlapping substrings (`123456` and `456789`) never mask `123456789`. Called by hot loops that expand the secret set once.
 * @param fact - The numeric or boolean fact value.
 * @param expandedSecrets - The expanded learner-secret strings from {@link expandLearnerSecretForms}.
 * @returns
 * - `true` when `String(fact)` is an exact member of `expandedSecrets`
 * - `false` otherwise
 * @example
 * isExactSecretScalarInExpanded(1e21, new Set(['1e 21', '1e+21'])) // => true
 * isExactSecretScalarInExpanded(123456789, new Set(['123456', '456789'])) // => false
 */
function isExactSecretScalarInExpanded(
  fact: number | boolean,
  expandedSecrets: ReadonlySet<string>,
): boolean {
  return expandedSecrets.size > 0 && expandedSecrets.has(String(fact))
}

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
  return isExactSecretScalarInExpanded(
    fact,
    expandLearnerSecretForms(secrets, false),
  )
}
