import { DEVIN_BRIDGE_REFUSAL_EXIT_MS } from '../constants'

/**
 * Writes the one refusal line of a stdio MCP bridge to stderr and ends the process with exit code 1 once the line is written, or after {@link DEVIN_BRIDGE_REFUSAL_EXIT_MS} when a full stderr pipe never calls the write back.
 * A lookup that never answers (a pending `realpath`, descriptor `stat` or read) keeps the event loop alive and cannot be cancelled, so only an explicit exit gives the chat the end of the stdio stream.
 * Called by the entry files of the Devin Desktop and the Claude Code bridges.
 * @param line - The recovery sentence, without a line break and without descriptor contents.
 * @example
 * exitAfterBridgeRefusal('Codebook is not running for /repo in this Devin Desktop window. ...')
 */
export function exitAfterBridgeRefusal(line: string): void {
  process.stderr.write(`${line}\n`, () => process.exit(1))
  // A full stderr pipe never calls the write back; this referenced timer ends the process anyway.
  setTimeout(() => process.exit(1), DEVIN_BRIDGE_REFUSAL_EXIT_MS)
}
