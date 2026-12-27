import { PHP_CHOICE_VALUE_MAX_CHARS } from '../constants'

import { isSecretPhpName } from './isSecretPhpName'
import { withoutQuotes } from './withoutQuotes'

/** The last word of a name whose value picks one of several known things: `SESSION_DRIVER`, `LOG_CHANNEL`, `date.timezone`, `KERNEL_CLASS`. */
const CHOICE_NAME =
  /(?:^APP_ENV|DRIVER|CONNECTION|STORE|CHANNEL|DISK|MAILER|LOCALE|TIMEZONE|CHARSET|ENCODING|CLASS)$/i
/** One word, as such a value is written: `database`, `Europe/Berlin`, `App\Kernel`. */
const CHOICE_VALUE = /^[\w./\\-]+$/
/** Words that say nothing about anybody, whatever setting has them: this machine, and a switch. */
const PUBLIC_VALUES: ReadonlySet<string> = new Set([
  'localhost',
  'http://localhost',
  '127.0.0.1',
  'disabled',
])

/**
 * Tells a setting that only chooses among known words (`SESSION_DRIVER=database`) from one that can hold a secret.
 *
 * Why it exists: a run hides every value of a project's settings, and Laravel's own `.env` would so blank the word `database` in each value and line of output, and PHPUnit's usual `<env name="REDIS_HOST" value="localhost"/>` the word `localhost`. The name decides first: `DB_PASSWORD=database` is a secret.
 * Called by {@link secretSettingValues} for each named value.
 *
 * @param name - The setting's name.
 * @param value - Its value, with or without the quotes of an `.env` file.
 * @returns Whether the value may be shown.
 * @example isChoiceSetting('SESSION_DRIVER', 'database') // => true
 * @example isChoiceSetting('DB_PASSWORD', 'database') // => false
 */
export function isChoiceSetting(name: string, value: string): boolean {
  if (isSecretPhpName(name)) return false
  const word = withoutQuotes(value)
  return (
    PUBLIC_VALUES.has(word) ||
    (CHOICE_NAME.test(name) &&
      word.length <= PHP_CHOICE_VALUE_MAX_CHARS &&
      CHOICE_VALUE.test(word))
  )
}
