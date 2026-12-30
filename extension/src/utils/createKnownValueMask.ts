import { cutSecretRangesIn } from './cutSecretRangesIn'
import { expandLearnerSecretForms } from './expandLearnerSecretForms'
import { maskRunSecrets } from './maskRunSecrets'

/** Every form in which known values can stand in a text, and the longest one. */
type KnownForms = { forms: Set<string>; longest: number }

/**
 * Makes the reader of the forms of a growing set of values; they are worked out anew only when the set changed.
 * Called by {@link createKnownValueMask} and by the live mask of an {@link OwnedApiServer}, which are asked for every text of a run.
 * @param values - Reads the values as they stand.
 * @example knownFormsOf(() => new Set(['hunter2']))().longest // => the length of the longest form of hunter2
 */
export function knownFormsOf(
  values: () => ReadonlySet<string>,
): () => KnownForms {
  let cached: (KnownForms & { key: string }) | undefined
  return () => {
    const now = values()
    const key = [...now].join('\u0000')
    if (cached?.key !== key) {
      const forms = expandLearnerSecretForms(now, true)
      const longest = Math.max(0, ...[...forms].map((form) => form.length))
      cached = { key, forms, longest }
    }
    return cached
  }
}

/**
 * Makes the mask of the values that a run knows and nobody may read: what the learner typed, and what the `.env` files of its server hold. The pieces that a debugger leaves of a long one it cut in the middle are hidden too ({@link cutSecretRangesIn}).
 * Called by {@link OwnedChromeExtensionRun} for a run with a server or with typed values.
 * @param values - Reads the values as they stand; one that is typed later is hidden from then on.
 * @returns The mask, which leaves a text alone while there is no value.
 * @example createKnownValueMask(() => new Set(['hunter2']))('Bearer hunter2') // => 'Bearer [masked]'
 */
export function createKnownValueMask(
  values: () => ReadonlySet<string>,
): (text: string) => string {
  const forms = knownFormsOf(values)
  return (text) =>
    values().size === 0
      ? text
      : maskRunSecrets(text, forms().forms, (shown) =>
          cutSecretRangesIn(shown, forms().forms),
        )
}
