import type { ConfiguredRuntimeSnapshot } from '../runtime'
import { hasUnmaskedLearnerSecret } from '../utils/hasNewlyKnownSecretInObservation'

/** What {@link LateSecrets} needs from the run. */
type LateSecretsOptions = {
  /** Every pause the run recorded so far. */
  recorded(): readonly ConfiguredRuntimeSnapshot[]
  /** Hides these from now on wherever the run is read or saved. */
  hide(secrets: readonly string[]): void
}

/**
 * Gives every text and number a pause read, each on a line of its own. The executed source is left out: it is code, bound by its hash.
 * Called by {@link LateSecrets}.
 * @example observedTextOf([snapshot]) // => 'browser\n…\nObXSegB8\n…'
 */
function observedTextOf(
  snapshots: readonly ConfiguredRuntimeSnapshot[],
): string {
  const texts: string[] = []
  JSON.stringify(snapshots, function observed(this: object, key, value) {
    const isSource = key === 'text' && 'hash' in this
    if (!isSource && (typeof value === 'string' || typeof value === 'number'))
      texts.push(String(value))
    return value as unknown
  })
  return texts.join('\n')
}

/**
 * Finds the secrets that a run learned after it had recorded them.
 *
 * Why it exists: the page's script holds a token (`const csrf`) and pauses before it sends it; only the request says that the text is a secret. By then the pause is recorded and can be saved. A secret that stands nowhere in the recording needs no more than the mask of PHP's side, so the few that do are picked: a page that polls brings new cookies with every request.
 * Created by {@link LaravelRun}, which tells it what each request brought and each pause the run records.
 * @example
 * const late = new LateSecrets({ recorded: () => run.snapshots, hide })
 * late.tell(['ObXSegB8']) // hides it when a pause before shows it
 * late.noteRecorded(snapshot) // hides what was told while this pause was read
 */
export class LateSecrets {
  private readonly told = new Set<string>()

  constructor(private readonly options: LateSecretsOptions) {}

  /** Takes what a request brought as a secret, and hides what of it was recorded before. */
  tell(secrets: readonly string[]): void {
    const added = secrets.filter((secret) => !this.told.has(secret))
    for (const secret of added) this.told.add(secret)
    this.hideIn(this.options.recorded(), added)
  }

  /** Takes a pause that was recorded just now: a request can have told a secret after the pause was read. */
  noteRecorded(snapshot: ConfiguredRuntimeSnapshot): void {
    this.hideIn([snapshot], [...this.told])
  }

  private hideIn(
    snapshots: readonly ConfiguredRuntimeSnapshot[],
    secrets: readonly string[],
  ): void {
    if (snapshots.length === 0 || secrets.length === 0) return
    const text = observedTextOf(snapshots)
    const standing = secrets.filter((secret) =>
      hasUnmaskedLearnerSecret(text, new Set([secret])),
    )
    if (standing.length > 0) this.options.hide(standing)
  }
}
