import { parseReactScriptsStartScript } from './parseReactScriptsStartScript'
import { parseViteDevScript } from './parseViteDevScript'

/** Reads a command with the start-script grammar of its adapter. @returns The refused elements, the variables written before it and the statements skipped before it. */
function readCommand(
  adapter: 'vite-dev' | 'react-scripts-dev',
  command: string,
): { refused: string[]; assignments: object; skippedStatements?: number } {
  if (adapter === 'vite-dev') {
    const reading = parseViteDevScript(command)
    return reading.accepted
      ? { refused: [], ...reading.script }
      : { refused: reading.refused, assignments: {} }
  }
  const { readiness, assignments } = parseReactScriptsStartScript(command)
  if (readiness.form === 'refused')
    return { refused: readiness.refused, assignments }
  return { refused: [], assignments, ...readiness }
}

/**
 * Lists what keeps a declared `devServer.command` from being the one start command of its adapter.
 *
 * Why it exists: the command stands in for a start script Codebook cannot read, so it must be as closed as that script's grammar, and its variables must pass the rules of `devServer.env` instead of slipping in before the command. Called by the version 3 refinement of the repository configuration ({@link operationsRepositoryConfigSchema}).
 * @param adapter - The declared adapter.
 * @param command - The declared command; never run by a shell.
 * @returns The refused elements by grammar word, never the command's own text; empty for a usable command.
 * @example
 * refusedDevServerCommand('vite-dev', 'vite --port 4183') // => []
 * refusedDevServerCommand('react-scripts-dev', 'PORT=4000 react-scripts start') // => ['a NAME=value assignment (declare it in devServer.env)']
 */
export function refusedDevServerCommand(
  adapter: 'vite-dev' | 'react-scripts-dev',
  command: string,
): string[] {
  const { refused, assignments, skippedStatements } = readCommand(
    adapter,
    command,
  )
  if (refused.length > 0) return refused
  return [
    ...(skippedStatements ? ['the operator &&'] : []),
    ...(Object.keys(assignments).length > 0
      ? ['a NAME=value assignment (declare it in devServer.env)']
      : []),
  ]
}
