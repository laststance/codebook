import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type { OneBasedLine } from '../domainTypes'

import { plainLldbName } from './plainLldbName'

/**
 * Finds the variable a name means at a stopped line when the frame lists several of that name: the one declared last before the line, which hides the others.
 *
 * Why it exists: `let scale = max(1, scale)` leaves two variables named `scale` in the frame, and the debugger tells them apart by their declarations. The compiler drops a binding from the list once its block ends, so of those listed the latest is the one the line reads. One declared below the line does not hold its value yet; one declared on the line itself may or may not, since a line can hold several statements, and then none is given.
 * Called by {@link inspectRustVariables} for the first name of a declared path.
 *
 * @param variables - What the debugger lists for the scope.
 * @param name - The name as the source writes it.
 * @param stop - The stopped line and its file. A macro's lines in another file do not compare with it; for Swift the debugger names a wrong file, so there only the bindings' own agreement counts.
 * @returns Its position in the list; -1 when the declarations do not decide it (one on the stopped line, none before it, two on one line, or one of another file, as a macro makes it).
 * @example findShadowingVariable([{ name: 'n @ a.rs:3', … }, { name: 'n @ a.rs:4', … }], 'n', { line: 9, path: 'src/a.rs' }) // => 1
 */
export function findShadowingVariable(
  variables: readonly DebugProtocol.Variable[],
  name: string,
  { line: stopLine, path }: { line: OneBasedLine; path: string },
): number {
  const candidates = variables.flatMap((variable, index) => {
    const listed = plainLldbName(variable.name)
    return listed.name === name ? [{ ...listed, index }] : []
  })
  const stopFile = path.endsWith('.swift')
    ? candidates[0]?.file
    : basename(path)
  const isDecidable = candidates.every(
    ({ file, line }) =>
      line !== undefined && line !== stopLine && file === stopFile,
  )
  if (!isDecidable) return -1
  const lines = candidates
    .map(({ line = stopLine }) => line)
    .filter((line) => line < stopLine)
  const latest = candidates.filter(({ line }) => line === Math.max(...lines))
  return latest.length === 1 ? (latest[0]?.index ?? -1) : -1
}
