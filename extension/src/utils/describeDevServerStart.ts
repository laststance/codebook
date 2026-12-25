import type { DevServerDeclaration } from '../devServerDeclarationSchema'

/** What {@link describeDevServerStart} words: the server, the script that would start it, what of the script is left out and what the run declares. */
type DevServerStartFacts = {
  /** The server Codebook starts itself, as the learner calls it. */
  server: 'Vite' | 'react-scripts'
  /** The `package.json` script the project starts it with. */
  script: 'dev' | 'start'
  /** How many statements stand before the script's last `&&`. */
  skippedStatements?: number | undefined
  /** The run's `devServer` declaration. */
  devServer?: DevServerDeclaration | undefined
}

/**
 * Words how a Vite or react-scripts start differs from the project's own start script: skipped preparation, a declared command in place of the script, declared variables by name only.
 *
 * Why it exists: Codebook starts the server itself and runs no script, so a step the project relies on would be missing without a word. The sentences are the run resource's `startNotes`, and the notes of `codebook_status` beside `ready`, which they never change. Called by {@link launchViteDevelopmentServer}, {@link launchReactScriptsDevelopmentServer} and the status readers.
 * @param facts - The start as Codebook makes it.
 * @returns One sentence per difference; none for a start that is the script's own.
 * @example
 * describeDevServerStart({ server: 'Vite', script: 'dev', skippedStatements: 1 })
 * // => ['Codebook starts Vite itself and skips 1 statement(s) before the last && of package.json scripts.dev. Whether that preparation is done has not been checked.']
 */
export function describeDevServerStart(facts: DevServerStartFacts): string[] {
  const { server, script, skippedStatements, devServer } = facts
  const sentences: string[] = []
  if (skippedStatements)
    sentences.push(
      `Codebook starts ${server} itself and skips ${skippedStatements} statement(s) before the last && of package.json scripts.${script}. Whether that preparation is done has not been checked.`,
    )
  if (devServer?.command !== undefined)
    sentences.push(
      `Codebook did not run package.json scripts.${script}: it starts the declared command \`${devServer.command}\`, and nothing else that script starts is running.`,
    )
  if (devServer?.env)
    sentences.push(
      `The server runs with these declared environment variables: ${Object.keys(devServer.env).join(', ')}.`,
    )
  return sentences
}
