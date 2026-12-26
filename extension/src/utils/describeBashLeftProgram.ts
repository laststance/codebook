/**
 * Says that a program of an ended script is still running, and what the learner can do about it.
 * Called by {@link OwnedBashScriptRun} for the run resource, and by {@link BashDebugServer} for the Debug Console, when the script's process group outlived `SIGKILL`.
 * @param processGroup - The script's process group.
 * @returns The sentence, without a capital letter and a full stop, as the run lists what it could not end.
 * @example describeBashLeftProgram(4711) // => 'a program the script started is still running in process group 4711, although …'
 */
export function describeBashLeftProgram(processGroup: number): string {
  return `a program the script started is still running in process group ${processGroup}, although Codebook sent it SIGTERM and SIGKILL: list it with "pgrep -l -g ${processGroup}" in a terminal, and end it there or restart the computer`
}
