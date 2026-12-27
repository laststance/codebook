import { stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { z } from 'zod'

import {
  PHPUNIT_CONFIGURATION_FILES,
  PHPUNIT_CONFIGURATION_LIMIT_BYTES,
} from '../constants'

import { askPhpCheck, type PhpChecker } from './askPhpCheck'
import { unreadablePhpSettings } from './phpTestRefusal'

/** One named element of `<php>` in a PHPUnit configuration. */
export type PhpunitSetting = {
  /** `env`, `server`, `ini`, `const`, `var`, `get`, `post`, `cookie`, `files` or `request`. */
  element: string
  name: string
  value: string
  /** The file it is written in, which can be one that the configuration includes. */
  file: string
}

const settingsAnswerSchema = z.union([
  z.object({
    settings: z.array(
      z.object({
        element: z.string(),
        name: z.string(),
        value: z.string(),
        file: z.string(),
      }),
    ),
  }),
  z.object({ unreadable: z.string(), why: z.string() }),
])

/** Finds the configurations of a folder, and refuses one that is no ordinary file of a reasonable size before PHP opens it. */
async function configurationsOf(packageRoot: string): Promise<string[]> {
  const found: string[] = []
  for (const name of PHPUNIT_CONFIGURATION_FILES) {
    const path = join(packageRoot, name)
    const entry = await stat(path).catch(() => undefined)
    if (!entry) continue
    if (!entry.isFile())
      throw unreadablePhpSettings(name, 'it is not a regular file')
    if (entry.size > PHPUNIT_CONFIGURATION_LIMIT_BYTES)
      throw unreadablePhpSettings(
        name,
        `it is over ${PHPUNIT_CONFIGURATION_LIMIT_BYTES} bytes`,
      )
    found.push(path)
  }
  return found
}

/**
 * Reads what a project's PHPUnit configurations set for PHP. PHP's own DOM reads the files, with their XInclude, as PHPUnit does; the first one is in force, and the others beside it are read as well, since they hold the same secrets.
 *
 * Why it exists: a password that `<env>` or `<server>` gives a test comes back in an exception or in the name of a data set, and a mask that did not know it would not say so. The settings also choose which PHPUnit `./phpunit` starts.
 * Called by {@link planPhpTestExecution}, and once more right before the test starts.
 *
 * @param checker - The PHP of the run.
 * @param packageRoot - The real folder PHPUnit starts in.
 * @returns Every named element of `<php>`, in the order of the files; empty without a configuration.
 * @throws `PHP_TEST_SOURCE_REFUSED` (`settings-unreadable`) for a file that is there and cannot be read whole. The refusal names a line at most: PHP's own sentence can quote a value.
 * @example await readPhpunitSettings(checker, '/repo') // => [{ element: 'env', name: 'DB_CONNECTION', value: 'testing', file: '/repo/phpunit.xml' }]
 */
export async function readPhpunitSettings(
  checker: PhpChecker,
  packageRoot: string,
): Promise<PhpunitSetting[]> {
  const files = await configurationsOf(packageRoot)
  const [first] = files
  if (first === undefined) return []
  const asked = await askPhpCheck(
    checker,
    { ask: 'settings', files },
    settingsAnswerSchema,
  )
  if ('failure' in asked)
    throw unreadablePhpSettings(
      basename(first),
      asked.failure === 'timeout'
        ? 'PHP did not read it in time'
        : 'PHP could not read it, perhaps because its extension `dom` is missing',
    )
  const { answer } = asked
  if ('unreadable' in answer)
    throw unreadablePhpSettings(basename(answer.unreadable), answer.why)
  return answer.settings
}
