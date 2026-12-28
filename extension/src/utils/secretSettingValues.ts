import { isChoiceSetting } from './isChoiceSetting'
import { isSecretPhpName } from './isSecretPhpName'
import type { NamedValue } from './readPhpEnvFileValues'
import { secretsInside } from './secretsInside'
import { withoutQuotes } from './withoutQuotes'

/** The name of the application, which its pages show and its classes can have: `APP_NAME`, `VITE_APP_NAME`. */
const APPLICATION_NAME = /(?:^|_)APP_NAME$/i

/** Writes a name so that `Order Desk`, `order_desk` and `order-desk` are one: a database or a folder is seldom written as the application calls itself. Called by {@link secretSettingValues}. */
const plainName = (name: string): string =>
  withoutQuotes(name)
    .toLowerCase()
    .replaceAll(/[\s_-]+/g, '')

/** Lists what commas divide in a secret, since Laravel takes `APP_PREVIOUS_KEYS` apart at them, whatever form the keys have. Called by {@link secretSettingValues}. */
const partsOfList = (value: string): string[] =>
  value.includes(',')
    ? withoutQuotes(value)
        .split(',')
        .map((part) => part.trim())
    : []

/**
 * Lists the texts that a run has to hide among the settings of a project.
 *
 * Why it exists: every value counts as a secret unless it is known not to be one. The name of the application is none: `APP_NAME=Bookshelf` would hide the class `Bookshelf` and the file `BookshelfController.php`, and other settings repeat it (`MAIL_FROM_NAME="${APP_NAME}"`, `DB_DATABASE=bookshelf`). Nor is the name of the project's folder, which stands in the path of every file: with it hidden, the question before a start cannot name what it starts. A setting named for a secret is one, whatever its value.
 * A secret that is a list is hidden in each of its parts, too.
 * Called by {@link PhpRunSecrets} with all settings it read.
 *
 * @param settings - The settings with their names.
 * @param folders - The names of the project's own folders: the one that holds the application, and those above it up to the repository's.
 * @returns The values, and the secrets inside them.
 * @example secretSettingValues([{ name: 'APP_NAME', value: 'Bookshelf' }, { name: 'DB_DATABASE', value: 'my_shelf' }, { name: 'DB_PASSWORD', value: 'hunter2-long' }], ['my-shelf']) // => ['hunter2-long']
 */
export function secretSettingValues(
  settings: readonly NamedValue[],
  folders: readonly string[],
): string[] {
  const projectNames = new Set(
    [
      ...folders,
      ...settings
        .filter(({ name }) => APPLICATION_NAME.test(name))
        .map(({ value }) => value),
    ].map(plainName),
  )
  const mayBeShown = ({ name, value }: NamedValue): boolean =>
    isChoiceSetting(name, value) ||
    (!isSecretPhpName(name) && projectNames.has(plainName(value)))
  return settings
    .filter((setting) => !mayBeShown(setting))
    .flatMap(({ name, value }) => [
      value,
      ...secretsInside(value),
      ...(isSecretPhpName(name) ? partsOfList(value) : []),
    ])
}
