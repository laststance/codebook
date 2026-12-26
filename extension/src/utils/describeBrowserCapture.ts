import type { RecordingCatalogEntry } from '../recordingSchemas'

/** The words a recording's status gives the hover text of a browser replay. */
const RECORDING_STATUS_WORDS: Record<RecordingCatalogEntry['status'], string> =
  {
    recording: 'recording',
    finalized: 'capture complete',
    partial: 'capture partial',
    interrupted: 'capture partial',
    unfinalized: 'capture partial',
  }

/**
 * Words how whole the evidence of a saved browser replay is, for its hover text in the Learning Library.
 *
 * Why it exists: a recording that was written to its end says nothing of a stop or a value the run went on without, and `capture complete` beside that line contradicted it; a test replay with such a gap reads `capture partial` too. Called by {@link SavedReplays.details}.
 *
 * @param recording - The state of the replay's recording; absent without one.
 * @param gaps - What the run went on without ({@link describeRunGaps}).
 * @returns The words.
 * @example
 * describeBrowserCapture('finalized', undefined) // => 'capture complete'
 * describeBrowserCapture('finalized', 'Went on without 1 declared stop') // => 'capture partial'
 */
export function describeBrowserCapture(
  recording: RecordingCatalogEntry['status'] | undefined,
  gaps: string | undefined,
): string {
  if (recording === undefined) return 'no recording'
  return RECORDING_STATUS_WORDS[
    recording === 'finalized' && gaps ? 'partial' : recording
  ]
}
