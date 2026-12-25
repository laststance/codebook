import type { NodeHistoryProfile } from '../nodeHistoryRepository'

import { NON_BROWSER_REPLAY_LABELS } from './studyRemovalMessages'

/**
 * Names the kind of a saved replay as the README's terms and the delete dialog do; called by {@link SavedReplays} for every row of the Learning Library.
 * @param profile - The history profile; `undefined` for a browser study.
 * @returns `Browser replay`, `Test replay`, `Server replay` and so on.
 * @example
 * savedReplayKind('bash-script') // => 'Bash script replay'
 * savedReplayKind(undefined)     // => 'Browser replay'
 */
export function savedReplayKind(
  profile: NodeHistoryProfile | undefined,
): string {
  return profile ? NON_BROWSER_REPLAY_LABELS[profile].title : 'Browser replay'
}
