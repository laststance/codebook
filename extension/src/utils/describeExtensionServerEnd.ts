import type { ExtensionReplayModel } from './buildExtensionReplayModel'
import { stripTerminalControls } from './stripTerminalControls'

/**
 * Words that the extension's own server had ended by itself, for the result of an Extension replay.
 *
 * Why it exists: a request without an answer and a stop that was never reached look like a fault of the extension, when its server was gone.
 * Called by {@link projectExtensionReplayViews} at the result.
 * @param end - How the server ended, as the result entry holds it; absent when it lived to the end of the run.
 * @returns The sentence, with the signal or the exit code when one is known; an empty string without an end.
 * @example describeExtensionServerEnd({ exitCode: 1, signal: null }) // => 'The API server had ended by itself (exit code 1).'
 */
export function describeExtensionServerEnd(
  end: NonNullable<ExtensionReplayModel['result']>['serverEnded'],
): string {
  if (!end) return ''
  // A process that a signal ended has no exit code.
  const how =
    end.signal === null
      ? end.exitCode !== null && `exit code ${end.exitCode}`
      : `signal ${stripTerminalControls(end.signal)}`
  return `The API server had ended by itself${how ? ` (${how})` : ''}.`
}
