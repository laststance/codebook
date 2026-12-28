import { createKnownValueMaskStage } from '../../utils/createKnownValueMaskStage'
import { expandLearnerSecretForms } from '../../utils/expandLearnerSecretForms'
import type { HeldServerHistory } from '../../utils/heldServerHistory'
import { maskLearnerSecretData } from '../../utils/maskLearnerSecretData'
import { maskRunSecrets } from '../../utils/maskRunSecrets'

/**
 * Builds the masks a waiting history gets from its run.
 * Called by the tests of {@link HeldServerHistory}.
 * @param secrets - The values the run knows; a test adds one when an answer names it. None hides nothing.
 * @returns The masks.
 * @example new HeldServerHistory(sink, runMasks(new Set(['k7Q2xW9b'])))
 */
export function runMasks(
  secrets: ReadonlySet<string> = new Set(),
): ConstructorParameters<typeof HeldServerHistory>[1] {
  const forms = (): string[] => [...expandLearnerSecretForms(secrets, true)]
  const text = (shown: string): string =>
    maskRunSecrets(shown, new Set(forms()))
  return {
    text,
    data: (value) => maskLearnerSecretData(value, secrets),
    path: text,
    outputStage: () =>
      createKnownValueMaskStage({
        mask: text,
        holdback: () => Math.max(0, ...forms().map(({ length }) => length)),
        forms,
        onWithheld: () => undefined,
      }),
  }
}
