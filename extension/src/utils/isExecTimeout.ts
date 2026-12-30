/**
 * Says whether `execFile` ended a program because its time ran out, not because the program failed.
 *
 * Why it exists: a busy machine answers late, and a program that is there must not read as missing. Called by {@link readChromeVersion} and {@link resolveExternalNode}.
 * @param error - What `execFile` rejected with.
 * @returns `true` for a program that was ended at its `timeout`.
 * @example isExecTimeout(Object.assign(new Error(), { killed: true })) // => true
 */
export function isExecTimeout(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    Reflect.get(error, 'killed') === true
  )
}
