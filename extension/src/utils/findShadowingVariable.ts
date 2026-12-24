import type { DebugProtocol } from '@vscode/debugprotocol'

import { plainLldbName } from './plainLldbName'

/**
 * Finds the variable a name means at a stopped line when the frame lists several of that name: the one declared last before the line, which hides the others.
 *
 * Why it exists: `let scale = max(1, scale)` leaves two variables named `scale` in the frame, and the debugger tells them apart by their declarations. The compiler drops a binding from the list once its block ends, so of those listed the latest is the one the line reads; one declared on the stopped line itself, or below it, does not hold its value yet.
 * Called by {@link inspectRustVariables} for the first name of a declared path.
 *
 * @param variables - What the debugger lists for the scope.
 * @param name - The name as the source writes it.
 * @param stopLine - The stopped line.
 * @returns Its position in the list; -1 when the declarations do not decide it (none before the line, two on one line, or several files, as a macro makes them).
 * @example findShadowingVariable([{ name: 'n @ a.rs:3', … }, { name: 'n @ a.rs:4', … }], 'n', 9) // => 1
 */
export function findShadowingVariable(
  variables: readonly DebugProtocol.Variable[],
  name: string,
  stopLine: number,
): number {
  const candidates = variables.flatMap((variable, index) => {
    const listed = plainLldbName(variable.name)
    return listed.name === name ? [{ ...listed, index }] : []
  })
  const isDecidable = candidates.every(
    ({ file, line }) => line !== undefined && file === candidates[0]?.file,
  )
  if (!isDecidable) return -1
  const lines = candidates
    .map(({ line = stopLine }) => line)
    .filter((line) => line < stopLine)
  const latest = candidates.filter(({ line }) => line === Math.max(...lines))
  return latest.length === 1 ? (latest[0]?.index ?? -1) : -1
}
