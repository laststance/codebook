/**
 * Says that a program of an ended run is still running, and what the learner can do about it.
 * Called by {@link OwnedDebuggedRunBase} for the run resource, and by {@link BashDebugServer} for the Debug Console, when the process group of a script or a PHP test outlived `SIGKILL`.
 * @param processGroup - The process group of what ran.
 * @param subject - What ran, as the run's words name it.
 * @returns The sentence, without a capital letter and a full stop, as the run lists what it could not end.
 * @example describeBashLeftProgram(4711) // => 'a program the script started is still running in process group 4711, although …'
 */
export function describeBashLeftProgram(
  processGroup: number,
  subject = 'script',
): string {
  return `a program the ${subject} started is still running in process group ${processGroup}, although Codebook sent it SIGTERM and SIGKILL: list it with "pgrep -l -g ${processGroup}" in a terminal, and end it there or restart the computer`
}
