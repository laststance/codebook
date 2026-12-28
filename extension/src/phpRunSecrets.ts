import { relative } from 'node:path'

import { PHP_MASKED_VALUE_MIN_CHARS } from './constants'
import type { PhpRunMask } from './phpTestRuntimeTypes'
import { foldersUpTo } from './utils/foldersUpTo'
import { withRootHiddenForms } from './utils/maskRustBinArgValues'
import { PhpSecretFinder } from './utils/phpSecretFinder'
import { unreadablePhpSettings } from './utils/phpTestRefusal'
import {
  type NamedValue,
  readPhpEnvFileValues,
} from './utils/readPhpEnvFileValues'
import type { PhpunitSetting } from './utils/readPhpunitSettings'
import { redactSecretText } from './utils/redactSecretText'
import { secretSettingValues } from './utils/secretSettingValues'

/** Lists the texts a value shows up as: whole and, for a value of several lines, each line, since output is read line by line. How PHP writes them is the matter of {@link PhpSecretFinder}. Called by {@link PhpRunSecrets}. */
function shownTexts(value: string): string[] {
  return [value, ...value.split(/[\r\n]+/).map((line) => line.trim())].filter(
    (text) => text.length >= PHP_MASKED_VALUE_MIN_CHARS,
  )
}

/**
 * Every text one `php-test` run has to hide, and the one mask made of them: the secrets of the `.env` files and of the PHPUnit configuration, and the token of the run's connections.
 *
 * Why it exists: the values, the output, the errors, the names of data sets, the dialog and the history have to hide the same texts; two lists would differ in the one that matters. The mask reads what is known at each call, so what the second reading adds counts everywhere at once.
 * Made by {@link OwnedPhpTestRun} before its plan's first sentence, and handed to the debugger, the reader of values and the history.
 *
 * @example
 * const secrets = new PhpRunSecrets(hidePath, token)
 * await secrets.read({ root: '/repo', packageRoot: '/repo', settings })
 * secrets.mask.hide('SQLSTATE: access denied for hunter2-long') // => 'SQLSTATE: access denied for [masked]'
 */
export class PhpRunSecrets {
  readonly mask: PhpRunMask
  private readonly values: Set<string>
  private known: PhpSecretFinder

  /**
   * @param hidePath - Hides the window's private folders.
   * @param connectionToken - What the run's PHP processes prove themselves with.
   */
  constructor(
    private readonly hidePath: (text: string) => string,
    connectionToken: string,
  ) {
    this.values = new Set([connectionToken])
    this.known = this.finder()
    this.mask = {
      hide: (text) => redactSecretText(this.known.mask(hidePath(text))),
      hidePath,
      knownOutput: {
        mask: (text) => this.known.mask(text),
        find: (text) => this.known.find(text),
      },
    }
  }

  /**
   * Reads the project's settings files; what is new is added, and nothing is taken away.
   * Called for the plan, and once more right before the test starts: a file can have changed while the learner was asked.
   * @param input - The repository's real root, the real folder the test starts in, and what the project's PHPUnit configurations set. The `.env` files of both folders and of those between them count: a package's test can start the application above it.
   * @returns Every setting it read, those of the PHPUnit configurations first; one name can have several values.
   * @throws `PHP_TEST_SOURCE_REFUSED` (`settings-unreadable`) for a file that is there and cannot be read: a mask with a hole would not say so.
   */
  async read(input: {
    root: string
    packageRoot: string
    settings: readonly PhpunitSetting[]
  }): Promise<NamedValue[]> {
    const found: NamedValue[] = [...input.settings]
    for (const folder of foldersUpTo(input.packageRoot, input.root))
      found.push(
        ...(await readPhpEnvFileValues(folder, (name, why) =>
          unreadablePhpSettings(
            [relative(input.root, folder), name].filter(Boolean).join('/'),
            why,
          ),
        )),
      )
    for (const value of secretSettingValues(found))
      for (const text of shownTexts(value)) this.values.add(text)
    this.known = this.finder()
    return found
  }

  private finder(): PhpSecretFinder {
    return new PhpSecretFinder(withRootHiddenForms(this.hidePath, this.values))
  }
}
