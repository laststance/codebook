/**
 * The failure of a Cursor Wiki update whose agent ran past a limit, thrown by {@link runCursorWikiUpdate}.
 * The extension tells it from a cancel or a failed agent by this type, never by its message or name, and records the run as `timed-out` instead of `failed`.
 * @example
 * try {
 *   await runCursorWikiUpdate('/repo', prompt, controller.signal, 1_200_000)
 * } catch (error) {
 *   error instanceof WikiUpdateTimeoutError // => true once the agent wrote nothing for 20 minutes
 * }
 */
export class WikiUpdateTimeoutError extends Error {
  /**
   * @param message - What happened, for a log.
   * @param wasSilent - Whether the agent wrote nothing for too long; `false` when the run as a whole took too long.
   */
  constructor(
    message: string,
    readonly wasSilent: boolean,
  ) {
    super(message)
  }
}
