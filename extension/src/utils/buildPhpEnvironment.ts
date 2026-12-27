import { buildNodeServerEnvironment } from './buildNodeServerEnvironment'

/** What names the learner's settings files to PHP: its own two variables, and those of Laravel Herd's PHP, one for each version. */
const PHP_SETTINGS_VARIABLE = /^(?:PHPRC|(?:HERD_PHP_\d+_|PHP_)INI_SCAN_DIR)$/

/**
 * Builds the restricted environment of the PHP a `php-test` run starts: the short list of every owned run, and where the learner's settings of PHP lie.
 *
 * Why it exists: a variable of the coding agent changes what PHPUnit prints (`laravel/pao` writes one line of JSON), and one of a database would reach a test that reads it from `.env` or `phpunit.xml` elsewhere. Without the settings variables PHP would read other settings than in the learner's terminal; an empty one says that it reads none, so it stays.
 * Called by {@link OwnedPhpTestRun} and by the environment's check of PHP.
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
  const allowed = {
    ...buildNodeServerEnvironment(inherited),
    ...Object.fromEntries(
      Object.entries(inherited).filter(([name]) =>
        PHP_SETTINGS_VARIABLE.test(name),
      ),
    ),
  }
  for (const [name, value] of Object.entries(allowed))
    if (value !== undefined) environment[name] = value
  return environment
}
