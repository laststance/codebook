import {
  NODE_TEST_FACT_PATH_LIMIT_CHARS,
  REPOSITORY_LITERAL_LIMIT_CHARS,
} from '../constants'
import type { NodeTestHistoryEntry } from '../nodeTestHistorySchemas'

import { stripTerminalControls } from './stripTerminalControls'

/** A stop's facts as a test history lists them. */
type TestShapedFacts = Extract<NodeTestHistoryEntry, { type: 'stop' }>['facts']

/**
 * Reads the mode of a server fact key (`value:<path>` or `type:<path>`); called by {@link toTestShapedFacts} for each recorded fact.
 * @param key - The recorded fact key.
 * @returns `'value'`, `'type'`, or `undefined` for a key without a known mode.
 * @example recordedFactMode('value:req.url') // => 'value'
 */
function recordedFactMode(key: string): 'value' | 'type' | undefined {
  if (key.startsWith('value:')) return 'value'
  if (key.startsWith('type:')) return 'type'
  return undefined
}

/**
 * Turns a server stop's recorded facts (a record keyed `<mode>:<path>`, written by the server history sink) into the fact list the shared replay path hands the native debugger, in recorded order; called by {@link adaptServerReplay} for a replay's stops and by {@link recordedStopsOf} for its figures.
 * @param facts - The stop's recorded facts; a key without a known `value:` or `type:` mode is skipped, never guessed.
 * @returns One fact per readable key; a displayed value that is not text is shown as its JSON.
 * @example toTestShapedFacts({ 'value:req.url': '/a' }) // => [{ path: 'req.url', mode: 'value', display: '/a' }]
 */
export function toTestShapedFacts(
  facts: Record<string, unknown>,
): TestShapedFacts {
  return Object.entries(facts).flatMap(([key, value]) => {
    const mode = recordedFactMode(key)
    if (!mode) return []
    const path = stripTerminalControls(key.slice(mode.length + 1))
    const display = stripTerminalControls(
      typeof value === 'string' ? value : JSON.stringify(value),
    )
    // A fact the shared test fact schema refuses (empty or over-long path, over-long display) is skipped, never truncated.
    if (
      path.length === 0 ||
      path.length > NODE_TEST_FACT_PATH_LIMIT_CHARS ||
      display.length > REPOSITORY_LITERAL_LIMIT_CHARS
    )
      return []
    return [{ path, mode, display }]
  })
}
