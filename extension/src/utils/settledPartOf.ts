import type { KnownValueMask } from './captureProcessOutput'
import { createOutputRedactor } from './createOutputRedactor'
import { createRootHidingStage } from './createRootHidingStage'
import { maskPartialSecretTail } from './maskPartialSecretTail'
import type { CauseRoots } from './sanitizeCause'

/** What {@link settledPartOf} hides beside the shapes of credentials. */
type SettledPartInput = {
  /** The run's private roots, hidden as in the server's output. */
  privateRoots?: CauseRoots
  /** The secret values the run knows (a typed password, a session cookie). */
  knownValues?: Pick<KnownValueMask, 'mask' | 'holdback' | 'forms'>
}

/**
 * Masks the known values of a text and cuts it before an ending that may be the start of one of them.
 * Called by {@link settledPartOf}.
 * @param text - The text, private roots hidden.
 * @param known - The run's known values; nothing is cut without them.
 * @returns The text up to the point where a known value may begin; nothing while the run may still learn a value.
 * @example withoutStartedValue('pw hunt', { mask: (text) => text, holdback: () => 7, forms: () => ['hunter2'] }) // => 'pw '
 */
function withoutStartedValue(
  text: string,
  known: SettledPartInput['knownValues'],
): string {
  if (!known) return text
  if (known.holdback() === Number.POSITIVE_INFINITY) return ''
  const masked = known.mask(text)
  // Every form the ending starts has the same matched length: the longest one.
  const [started] = maskPartialSecretTail(masked, known.forms?.() ?? []).started
  return started ? masked.slice(0, masked.length - started.matched) : masked
}

/**
 * Gives the part of an unfinished text that may be shown: up to the last point at which no secret can be cut in two.
 *
 * Why it exists: a stream is shown while it is open, and what has arrived may end inside a password, a session value, a token or a private path, whose start alone no mask recognizes. The text goes through the stages of the server's output ({@link captureProcessOutput}) without their end, so whatever they would hold back for more text is left out: the start of a private root, an ending that begins a known value, and the last word or line that may still become a credential. Called by the node-server run for an open response, also when the run ends.
 * @param text - Everything that has arrived, from its beginning.
 * @param input - The run's private roots and known values.
 * @returns The masked text that may be shown; the same beginning, longer, once more has arrived.
 * @example settledPartOf('data: 1\n\ndata: ghp_abc', {}) // => 'data: 1\n\ndata: '
 */
export function settledPartOf(text: string, input: SettledPartInput): string {
  const { privateRoots, knownValues } = input
  const rootsHidden = privateRoots
    ? createRootHidingStage(privateRoots).write(text)
    : text
  return createOutputRedactor().write(
    withoutStartedValue(rootsHidden, knownValues),
  )
}
