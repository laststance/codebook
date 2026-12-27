import { spawnSync } from 'node:child_process'

import { buildPhpEnvironment } from '../../utils/buildPhpEnvironment'
import {
  type PhpInstallation,
  readPhpInstallation,
} from '../../utils/readPhpInstallation'

/** What a PHP of this machine says about itself; nothing where there is none. */
function said(phpArguments: string[]): string {
  const { status, stdout } = spawnSync('php', phpArguments, {
    encoding: 'utf8',
    env: buildPhpEnvironment(process.env),
  })
  return status === 0 ? stdout.trim() : ''
}

const version =
  process.platform === 'win32'
    ? ''
    : said(['-d', 'xdebug.mode=off', '-r', 'echo PHP_VERSION;'])

/** Why a test that needs PHP itself is skipped here; `false` where it runs. */
export const NO_PHP = /^8\.[1-9]/.test(version)
  ? false
  : 'no PHP 8.1 on this machine'
/** The same for a test whose text holds what PHP reads from 8.2 on, as `readonly class`. */
export const NO_PHP_8_2 = version.startsWith('8.1.')
  ? 'the PHP of this machine is older than 8.2'
  : NO_PHP

let installation: ReturnType<typeof readPhpInstallation> | undefined

/** This machine's PHP with its Xdebug, as a run finds it, or why a test that needs both is skipped. */
export async function phpWithXdebug(): Promise<
  { installation: PhpInstallation } | { skip: string }
> {
  if (NO_PHP) return { skip: NO_PHP }
  installation ??= readPhpInstallation(
    buildPhpEnvironment(process.env),
    process.cwd(),
    new AbortController().signal,
  )
  const found = await installation
  return 'missing' in found
    ? { skip: 'no PHP with Xdebug on this machine' }
    : { installation: found }
}
