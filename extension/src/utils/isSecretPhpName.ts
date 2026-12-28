import { isSecretName } from './isSecretName'

/** The key of a Laravel application, which encrypts its cookies: `APP_KEY`, `app.key`, `appKey`, and the keys before it. */
const LARAVEL_KEY = /^\$?app[_.]?(?:previous[_.]?)?keys?$/i
/** A password that is typed twice: `password_confirmation`, which Laravel's rule `confirmed` asks for, and its like. */
const REPEATED_PASSWORD = /passw(?:or)?d[_-]?(?:confirmation|confirm|repeat)$/i
/** What PHP itself calls the password and the answer of an HTTP login, as a server variable or as a header: `PHP_AUTH_PW`, `php-auth-pw`. */
const HTTP_LOGIN = /^(?:http[_-])?php[_-]auth[_-](?:pw|digest)$/i

/**
 * Tells whether a name holds a secret in a PHP program: by the words every language uses, and by those that PHP and its frameworks have of their own.
 *
 * Why it exists: a value, a setting and a line of source have to be judged alike; `APP_KEY` was once hidden in the source and shown as a variable. Other languages do not need these names: `appKey` of a push service is public.
 * Called by {@link judgePhpMembers} for values, {@link maskSavedDebugSnapshot} for those of a replay, {@link isChoiceSetting} and {@link secretSettingValues} for the settings of a project, and {@link secretNameStrength} for PHP source.
 *
 * @param name - A variable, property, key, setting or header.
 * @returns Whether its value is hidden.
 * @example isSecretPhpName('password_confirmation') // => true
 * @example isSecretPhpName('PHP_AUTH_USER') // => false
 */
export function isSecretPhpName(name: string): boolean {
  return (
    isSecretName(name) ||
    LARAVEL_KEY.test(name) ||
    REPEATED_PASSWORD.test(name) ||
    HTTP_LOGIN.test(name)
  )
}
