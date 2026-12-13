import { redactSecretText } from './redactSecretText'

/**
 * Gives the one recorded identity of a repository-relative path in a rust-test history: private roots hidden, then secrets masked once.
 * Why: the header, the `source` entry, the stop entry and the stop snapshot's top-frame `source.name` must hold one string, so the replay's source check ({@link nodeStopSourceMatches}) compares like with like also for a file whose name holds credential-shaped text. It is the same text the history sink's own hiding gives, so a name the sink hides again stays equal.
 * Called by {@link buildRustTestHistoryHeader}, {@link RustTestHistorySinkImpl} for every stop, and by the capture that builds a stop's snapshot.
 * @param path - The repository-relative path as declared.
 * @param hideRoots - Hides the private roots of a text, frozen for the run.
 * @returns The path as every file of the history records it.
 * @example
 * recordedPath('src/lib.rs', (text) => text) // => 'src/lib.rs'
 * recordedPath('ghp_' + 'a'.repeat(36) + '/lib.rs', (text) => text) // => '[masked]/lib.rs'
 */
export function recordedPath(
  path: string,
  hideRoots: (text: string) => string,
): string {
  return redactSecretText(hideRoots(path))
}
