import { SERVER_LAST_LINE_LIMIT_CHARS } from '../constants'

import { stripTerminalControls } from './stripTerminalControls'

/**
 * Gives the last line a project's server printed, for the failure of a run that waited for it in vain.
 * Called by {@link ConfiguredBrowserRun} with output that is masked already.
 * @param output - The end of the server's output.
 * @returns The line without what a terminal would interpret, cut to {@link SERVER_LAST_LINE_LIMIT_CHARS}; `undefined` when nothing was printed.
 * @example lastPrintedLineOf('Ready\n○ Compiling /shop ...\n\n') // => '○ Compiling /shop ...'
 */
export function lastPrintedLineOf(output: string): string | undefined {
  const line = stripTerminalControls(output)
    .split('\n')
    .map((text) => text.trim())
    .findLast((text) => text !== '')
  if (line === undefined || line.length <= SERVER_LAST_LINE_LIMIT_CHARS)
    return line
  return `${line.slice(0, SERVER_LAST_LINE_LIMIT_CHARS)}…`
}
