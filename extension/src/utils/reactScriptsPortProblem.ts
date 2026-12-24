import { DEVELOPMENT_SERVER_MAX_PORT } from '../constants'

/**
 * Says why a variable of `devServer.env` cannot set the port of a react-scripts app.
 *
 * Why it exists: react-scripts falls back to 3000 without a word when `PORT` is no port, so the app would run where the learner did not ask for it. Called by the version 3 refinement of the repository configuration ({@link operationsRepositoryConfigSchema}) for each declared variable of a `react-scripts-dev` run.
 * @param name - The variable's name; every other variable than the port has no problem here.
 * @param value - The variable's value; never part of the answer.
 * @returns The refusal sentence, or `undefined` for a usable port and for any other variable.
 * @example
 * reactScriptsPortProblem('PORT', '4000') // => undefined
 * reactScriptsPortProblem('PORT', '65536') // => 'expected a port: a whole number from 1 to 65535.'
 */
export function reactScriptsPortProblem(
  name: string,
  value: string,
): string | undefined {
  if (name.toUpperCase() !== 'PORT') return undefined
  // Codebook sets PORT itself, so a differently cased twin would sit beside it or, on Windows, replace it.
  if (name !== 'PORT')
    return 'expected the port as PORT, in capitals, the only spelling react-scripts reads.'
  const port = /^\d{1,5}$/.test(value) ? Number(value) : 0
  return port >= 1 && port <= DEVELOPMENT_SERVER_MAX_PORT
    ? undefined
    : `expected a port: a whole number from 1 to ${DEVELOPMENT_SERVER_MAX_PORT}.`
}
