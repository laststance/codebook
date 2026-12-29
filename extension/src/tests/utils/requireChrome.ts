import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import type { TestContext } from 'node:test'
import { promisify } from 'node:util'

import { CHROME_EXTENSION_MIN_VERSION } from '../../constants'
import { resolveChromeExecutable } from '../../utils/resolveChromeExecutable'

/**
 * Gives Chrome for a real-Chrome test, fails in CI without one, and skips the test locally.
 * @param context - The test, which is skipped where no Chrome is found.
 * @returns The executable's path; `undefined` for a skipped test.
 * @example const chrome = await requireChrome(context)
 */
export async function requireChrome(
  context: TestContext,
): Promise<string | undefined> {
  const executable = await resolveChromeExecutable(
    process.env.CODEBOOK_CHROME_EXECUTABLE ?? '',
    process.platform,
    process.env.PATH,
    (path) =>
      stat(path).then(
        (entry) => entry.isFile(),
        () => false,
      ),
  )
  const printed =
    executable === undefined
      ? ''
      : await promisify(execFile)(executable, ['--version']).then(
          ({ stdout }) => stdout,
          () => '',
        )
  const major = Number(/(\d+)\.\d+\.\d+\.\d+/.exec(printed)?.[1] ?? 0)
  if (major >= CHROME_EXTENSION_MIN_VERSION) return executable
  const reason = `Google Chrome ${CHROME_EXTENSION_MIN_VERSION} or later is needed; found ${printed.trim() || 'none'}.`
  if (process.env.CI === 'true') throw new Error(reason)
  context.skip(reason)
  return undefined
}
