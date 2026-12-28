import { devServerEnvProblem } from './devServerEnvProblem'
import { isSecretName } from './isSecretName'

/** Variables Codebook sets for PHP's web server, and those that say where PHP reads its settings or how Xdebug behaves; compared upper-cased. */
const PHP_OWNED_NAME =
  /^(?:APP_URL|PHP_CLI_SERVER_WORKERS|DBGP_COOKIE|PHPRC|(?:HERD_PHP_\d+_|PHP_)INI_SCAN_DIR|XDEBUG_.*)$/

/** The names of Laravel's own keys: by its words alone `APP_KEY` is an ordinary name elsewhere, so {@link isSecretName} does not know it. */
const LARAVEL_KEY_NAMES: ReadonlySet<string> = new Set([
  'APP_KEY',
  'APP_PREVIOUS_KEYS',
])

/**
 * Says why a declared variable of `phpServer.env` is refused, without quoting its value.
 *
 * Why it exists: the variables win over the project's `.env` file, and the declaration is saved with the replay, so it may hold no secret and nothing Codebook sets for PHP itself. What holds for every server's variables is {@link devServerEnvProblem}'s.
 * Called for each entry by {@link addEnvironmentIssues} from {@link phpServerDeclarationSchema}.
 * @param name - The variable's name.
 * @param value - The variable's value; never part of the answer.
 * @returns The refusal sentence, or `undefined` for a variable that can be set.
 * @example
 * phpServerEnvProblem('QUEUE_CONNECTION', 'sync') // => undefined
 * phpServerEnvProblem('APP_URL', 'http://localhost') // => 'expected a variable the app itself reads: Codebook sets APP_URL for the run.'
 */
export function phpServerEnvProblem(
  name: string,
  value: string,
): string | undefined {
  const upperName = name.toUpperCase()
  if (PHP_OWNED_NAME.test(upperName))
    return `expected a variable the app itself reads: Codebook sets ${name} for the run.`
  if (
    LARAVEL_KEY_NAMES.has(upperName) ||
    isSecretName(name) ||
    isSecretName(upperName)
  )
    return `configuration.phpServer.env.${name} is a secret name. This configuration is saved; put the value into the project's .env file.`
  return devServerEnvProblem(name, value)
}
