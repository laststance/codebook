import { isSecretName } from './isSecretName'
import { maskSecretQueryValues } from './maskSecretQueryValues'

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Matches ASCII control characters; a NUL ends a variable for the system, the others would break the lines the run prints. */
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/

/** Variables Codebook sets itself for every dev server it starts, or that decide where the programs and folders of the run are found; compared upper-cased, since Windows ignores the case. */
const OWNED_NAMES: ReadonlySet<string> = new Set([
  'BROWSER',
  'CI',
  'CLICOLOR_FORCE',
  'FORCE_COLOR',
  'HOME',
  'HOST',
  'HUSKY',
  'LOGNAME',
  'NO_COLOR',
  'PATH',
  'PNPM_HOME',
  'SHELL',
  'TMPDIR',
  'USER',
])

/** Variables that load code, open a debugger or name a program for Node, the system's linker, a package manager or a native build tool: they could run code from outside the checkout. `NODE_ENV` is no such variable. */
const CODE_LOADING_NAME =
  /^(?:NODE_(?!ENV$)|LD_|DYLD_|NPM_|BUN_|CODEBOOK_|COREPACK_)|_(?:BINARY|LIBRARY)(?:_PATH)?$/

/**
 * Says why a declared environment variable of a server is refused, without quoting its value.
 *
 * Why it exists: `devServer.env` and the `env` of a node-server run let a declaration set a variable as the learner would before the command; it must carry no secret (the configuration is saved and the chat reads it), replace nothing Codebook sets, and load no code. Called for each entry by {@link addEnvironmentIssues}.
 * @param name - The variable's name.
 * @param value - The variable's value; never part of the answer.
 * @param verb - What Codebook does with the variables it owns: it `sets` them for a dev server, and `keeps` them as they are for a node server.
 * @returns The refusal sentence, or `undefined` for a variable that can be set.
 * @example
 * devServerEnvProblem('HTTPS', '0') // => undefined
 * devServerEnvProblem('NODE_OPTIONS', '--inspect') // => 'expected a variable the app itself reads: NODE_OPTIONS can load code or move the debugger.'
 */
export function devServerEnvProblem(
  name: string,
  value: string,
  verb: 'sets' | 'keeps' = 'sets',
): string | undefined {
  if (!VARIABLE_NAME.test(name))
    return 'expected a variable name of letters, digits and "_" that does not begin with a digit.'
  const upperName = name.toUpperCase()
  if (OWNED_NAMES.has(upperName))
    return `expected a variable the app itself reads: Codebook ${verb} ${name} for the run.`
  if (CODE_LOADING_NAME.test(upperName))
    return `expected a variable the app itself reads: ${name} can load code or move the debugger.`
  // The configuration is saved with the replay and the chat reads it, so no secret may stand in it.
  if (isSecretName(name) || isSecretName(upperName))
    return `expected no secret: ${name} is named like one, and this configuration is saved. Ask the learner to put it in the app's own .env file.`
  if (CONTROL_CHARACTERS.test(value))
    return 'expected a value without control characters.'
  // A URL carries a credential in its query as well as in its shape.
  return maskSecretQueryValues(value) === value
    ? undefined
    : "expected no secret: this value has the shape of a credential, and this configuration is saved. Ask the learner to put it in the app's own .env file."
}
