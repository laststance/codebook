import { buildNodeServerEnvironment } from './buildNodeServerEnvironment'

/** What names the learner's settings files to PHP: its own two variables, and those of Laravel Herd's PHP, one for each version. */
const PHP_SETTINGS_VARIABLE = /^(?:PHPRC|(?:HERD_PHP_\d+_|PHP_)INI_SCAN_DIR)$/

/**
 * Picks the variables that say where the learner's settings of PHP lie.
 * Called by {@link buildPhpEnvironment}, and for the Vite of a Laravel page, whose plugins start `php artisan`.
 * @param inherited - The editor host environment.
 * @returns Those that are set, an empty one too: it says that PHP reads no further settings.
 * @example phpSettingsVariablesOf({ PATH: '/usr/bin', PHPRC: '/etc/php' }) // => { PHPRC: '/etc/php' }
 */
export function phpSettingsVariablesOf(
  inherited: NodeJS.ProcessEnv,
): Record<string, string> {
  const variables: Record<string, string> = {}
  for (const [name, value] of Object.entries(inherited))
    if (value !== undefined && PHP_SETTINGS_VARIABLE.test(name))
      variables[name] = value
  return variables
}

/**
 * Builds the restricted environment of the PHP a run starts: the short list of every owned run, and where the learner's settings of PHP lie.
 *
 * Why it exists: a variable of the coding agent changes what PHPUnit prints (`laravel/pao` writes one line of JSON), and one of a database would reach a test that reads it from `.env` or `phpunit.xml` elsewhere. Without the settings variables PHP would read other settings than in the learner's terminal; an empty one says that it reads none, so it stays.
 * Called by {@link OwnedPhpTestRun}, for the web server of a page by {@link buildLaravelEnvironment}, and by the environment's check of PHP.
 *
 * @param inherited - The editor host environment to filter.
 * @returns The variables PHP gets; Codebook's debugger adds its own two.
 * @example
 * buildPhpEnvironment({ PATH: '/usr/bin', PHPRC: '/etc/php', DB_HOST: 'db', AI_AGENT: 'claude' })
 * // => { PATH: '/usr/bin', PHPRC: '/etc/php' }
 */
export function buildPhpEnvironment(
  inherited: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const environment: Record<string, string> = {}
  for (const [name, value] of Object.entries(
    buildNodeServerEnvironment(inherited),
  ))
    if (value !== undefined) environment[name] = value
  return { ...environment, ...phpSettingsVariablesOf(inherited) }
}
