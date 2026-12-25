import { SAVED_REPLAY_LABEL_MAX_CHARS } from '../constants'

import { stripTerminalControls } from './stripTerminalControls'

/**
 * Picks the name a saved replay is listed by and puts it on one line, so the Learning Library, the Quick Pick of saved replays, the Saved studies list and the delete dialog start with the same words; called by {@link SavedReplays} for every row.
 * @param candidates - The names a study offers, the best first: its title, its question, then what it ran.
 * @returns
 * - The first candidate that holds a visible character, without control characters, on one line, cut to {@link SAVED_REPLAY_LABEL_MAX_CHARS} characters with "…" when it is longer
 * - `undefined` when no candidate does
 * @example
 * savedReplayLabel([undefined, 'How is an\ninvoice added?']) // => 'How is an invoice added?'
 * savedReplayLabel(['', undefined])                          // => undefined
 */
export function savedReplayLabel(
  candidates: readonly (string | undefined)[],
): string | undefined {
  for (const candidate of candidates) {
    const line = stripTerminalControls(candidate ?? '')
      .replace(/\s+/gu, ' ')
      .trim()
    if (!line) continue
    const characters = Array.from(line)
    return characters.length > SAVED_REPLAY_LABEL_MAX_CHARS
      ? `${characters
          .slice(0, SAVED_REPLAY_LABEL_MAX_CHARS - 1)
          .join('')
          .trimEnd()}…`
      : line
  }
  return undefined
}
