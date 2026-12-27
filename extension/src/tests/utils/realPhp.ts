import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { PhpCompiler } from '../../phpDebugTypes'

/** A PHP of this machine with an Xdebug and an OPcache that fit it. */
export type RealPhp = PhpCompiler & {
  /** `8.5.13`. */
  version: string
  /** What this PHP scans for its learner's settings. */
  scanPath: string
  /** Whether the learner's settings load Xdebug already; a second time is a warning in the output. */
  isXdebugLoaded: boolean
  /** Whether it has `pcntl` and `posix`. */
  hasPcntl: boolean
}

/** What a started PHP gets of the environment. */
export const PHP_ENVIRONMENT = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }

const FACTS = `ob_start(); phpinfo(INFO_GENERAL);
preg_match('/^Scan this dir for additional .ini files => (.*)$/m', ob_get_clean(), $scan);
echo "facts ", json_encode([PHP_VERSION, ini_get('extension_dir'), $scan[1] ?? '', extension_loaded('Zend OPcache'), extension_loaded('pcntl') && extension_loaded('posix'), php_uname('m'), extension_loaded('xdebug')]), "\\n";`

/** What a PHP says of itself; nothing when it does not start. */
function factsOf(php: string, options: string[] = []): unknown[] {
  try {
    const printed = execFileSync(php, [...options, '-r', FACTS], {
      env: { ...PHP_ENVIRONMENT, HOME: homedir() },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    })
    return JSON.parse(/^facts (.*)$/m.exec(printed)?.[1] ?? '[]')
  } catch {
    return []
  }
}

function realPhpAt(php: string): RealPhp[] {
  if (!existsSync(php)) return []
  const [
    version,
    extensionFolder,
    scanned,
    ,
    hasPcntl,
    machine,
    isXdebugLoaded,
  ] = factsOf(php)
  if (typeof version !== 'string') return []
  const [major, minor] = version.split('.')
  const xdebugFile = [
    join(String(extensionFolder), 'xdebug.so'),
    `/Applications/Herd.app/Contents/Resources/xdebug/xdebug-${major}${minor}-${machine === 'arm64' ? 'arm64' : 'x86'}.so`,
  ].find(existsSync)
  const opcacheFile = join(String(extensionFolder), 'opcache.so')
  const hasOwnOpcache = factsOf(php, ['-n'])[3] === true
  if (!xdebugFile || !(hasOwnOpcache || existsSync(opcacheFile))) return []
  return [
    {
      php,
      version,
      environment: PHP_ENVIRONMENT,
      xdebugFile,
      ...(hasOwnOpcache ? {} : { opcacheFile }),
      readingSettings: { short_open_tag: '1' },
      scanPath: scanned === '(none)' ? '' : String(scanned),
      isXdebugLoaded: isXdebugLoaded === true,
      hasPcntl: hasPcntl === true,
    },
  ]
}

const HERD = join(homedir(), 'Library/Application Support/Herd/bin')

/** Every PHP with Xdebug here, one for each version: the first `php` of PATH, and those of Laravel Herd. */
const PHPS = [
  ...(process.env.PATH ?? '').split(':').map((folder) => join(folder, 'php')),
  join(HERD, 'php'),
  join(HERD, 'php83'),
]
  .flatMap(realPhpAt)
  .filter(
    ({ version }, index, all) =>
      all.findIndex((other) => other.version === version) === index,
  )

/** The PHPs a test runs on, or one entry that is skipped by name where there is none. */
export const REAL_PHPS: ReadonlyArray<{
  label: string
  skip: string | false
  real: RealPhp
}> =
  PHPS.length > 0
    ? PHPS.map((real) => ({ label: `PHP ${real.version}`, skip: false, real }))
    : [
        {
          label: 'PHP',
          skip: 'no PHP with Xdebug on this machine',
          real: {
            php: '',
            version: '',
            environment: {},
            xdebugFile: '',
            readingSettings: {},
            scanPath: '',
            isXdebugLoaded: false,
            hasPcntl: false,
          },
        },
      ]
