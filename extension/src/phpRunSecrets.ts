import { relative } from 'node:path'

import { PHP_MASKED_VALUE_MIN_CHARS } from './constants'
import type { PhpRunMask } from './phpTestRuntimeTypes'
import { CUT_MARK, maskCutSecrets } from './utils/maskCutSecrets'
import {
  type CliArgKnownValueMask,
  createCliArgKnownValueMask,
} from './utils/maskRustBinArgValues'
import { unreadablePhpSettings } from './utils/phpTestRefusal'
import { phpWrittenForms } from './utils/phpWrittenForms'
import {
  type NamedValue,
  readPhpEnvFileValues,
} from './utils/readPhpEnvFileValues'
import type { PhpunitSetting } from './utils/readPhpunitSettings'
import { redactSecretText } from './utils/redactSecretText'
import { secretSettingValues } from './utils/secretSettingValues'

/** Lists the texts a value shows up as: whole and, for a value of several lines, each line, since output is read line by line; each in every way PHP writes it. Called by {@link PhpRunSecrets}. */
function shownForms(value: string): string[] {
  return [value, ...value.split(/[\r\n]+/).map((line) => line.trim())]
    .filter((text) => text.length >= PHP_MASKED_VALUE_MIN_CHARS)
    .flatMap(phpWrittenForms)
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
  private known: CliArgKnownValueMask | undefined

  /**
   * @param hidePath - Hides the window's private folders.
   * @param connectionToken - What the run's PHP processes prove themselves with.
   */
  constructor(
    private readonly hidePath: (text: string) => string,
    connectionToken: string,
  ) {
    this.values = new Set([connectionToken])
    this.known = this.compiled()
    const hideKnown = (text: string): string =>
      maskCutSecrets(this.known?.maskText(text) ?? text, this.values)
    this.mask = {
      hide: (text) => redactSecretText(hideKnown(hidePath(text))),
      hidePath,
      knownOutput: {
        mask: hideKnown,
        // The beginning of a secret with the mark of its cut can be longer than the secret.
        holdback: () =>
          (this.known?.knownValues.holdback() ?? 0) + CUT_MARK.length,
        forms: () => this.known?.knownValues.forms?.() ?? [],
        onWithheld: () => undefined,
      },
    }
  }

  /**
   * Reads the project's settings files; what is new is added, and nothing is taken away.
   * Called for the plan, and once more right before the test starts: a file can have changed while the learner was asked.
   * @param input - The repository's real root, the package's real folder, and what its PHPUnit configurations set.
   * @throws `PHP_TEST_SOURCE_REFUSED` (`settings-unreadable`) for a file that is there and cannot be read: a mask with a hole would not say so.
   */
  async read(input: {
    root: string
    packageRoot: string
    settings: readonly PhpunitSetting[]
  }): Promise<void> {
    const found: NamedValue[] = [...input.settings]
    for (const folder of new Set([input.packageRoot, input.root]))
      found.push(
        ...(await readPhpEnvFileValues(folder, (name, why) =>
          unreadablePhpSettings(
            [relative(input.root, folder), name].filter(Boolean).join('/'),
            why,
          ),
        )),
      )
    for (const value of secretSettingValues(found))
      for (const form of shownForms(value)) this.values.add(form)
    this.known = this.compiled()
  }

  private compiled(): CliArgKnownValueMask | undefined {
    return createCliArgKnownValueMask(this.hidePath, [], () => undefined, [
      ...this.values,
    ])
  }
}
