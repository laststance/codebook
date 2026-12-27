import type { NodeHistorySummary } from '../nodeHistorySummary'

import { describeBashScriptReplayRow } from './describeBashScriptReplay'
import { describeExtensionReplayRow } from './describeExtensionReplay'
import { describeScriptReplayRow } from './describeNodeScriptReplay'
import { describeServerReplayRow } from './describeNodeServerReplay'
import { describeNodeTestReplay } from './describeNodeTestReplay'
import { describePhpTestReplayRow } from './describePhpTestReplay'
import { describeRustBinReplayRow } from './describeRustBinReplay'
import { describeRustTestReplayRow } from './describeRustTestReplay'
import { describeSwiftTestReplayRow } from './describeSwiftTestReplay'

/**
 * Words one Saved studies row of a saved history by its profile: a server, script, Rust test, Extension or test replay, each in its own row words.
 * Called by {@link SavedReplays} for the Saved studies entries and the hover texts of the Learning Library, and by {@link StudyWorkspace} for the delete dialog.
 * @param history - The history's summary, its texts already free of controls.
 * @returns The row's outcome text.
 * @example describeHistoryReplayRow(rustSummary) // => 'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → Test passed · 2 of 2 stops · Saved'
 */
export function describeHistoryReplayRow(history: NodeHistorySummary): string {
  switch (history.profile) {
    case 'node-server':
      return describeServerReplayRow(history)
    case 'node-script':
      return describeScriptReplayRow(history)
    case 'rust-test':
      return describeRustTestReplayRow(history)
    case 'rust-bin':
      return describeRustBinReplayRow(history)
    case 'swift-test':
      return describeSwiftTestReplayRow(history)
    case 'bash-script':
      return describeBashScriptReplayRow(history)
    case 'php-test':
      return describePhpTestReplayRow(history)
    case 'chrome-extension':
      return describeExtensionReplayRow(history)
    case 'node-test':
      return describeNodeTestReplay({ kind: 'saved-row', summary: history })
  }
}
