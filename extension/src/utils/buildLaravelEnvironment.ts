import { LARAVEL_SERVER_WORKERS } from '../constants'

import { buildPhpEnvironment } from './buildPhpEnvironment'

/** What Laravel takes for the address of an application that names none. */
const LARAVEL_DEFAULT_URL = 'http://localhost'

/** Reads an address; nothing for a text that is no whole one. */
const addressOf = (text: string): URL | undefined =>
  URL.parse(text) ?? undefined

/** Gives the folder of its usual address under which a web server of the learner serves the application, without a slash at its end; `''` for one that has an address of its own. */
const folderOf = (project: ReadonlyMap<string, string>): string =>
  addressOf(project.get('APP_URL') || LARAVEL_DEFAULT_URL)?.pathname.replace(
    /\/+$/,
    '',
  ) ?? ''

/** Takes that folder away from a path: the run serves the application at the root of its address, as `php artisan serve` does. @example belowFolder('/shop/static', '/shop') // => '/static' */
const belowFolder = (path: string, folder: string): string =>
  path === folder || path.startsWith(`${folder}/`)
    ? path.slice(folder.length)
    : path

/** Reads which path of the application's own address its assets have; nothing for an address elsewhere. @example ownAssetPathOf(new Map([['ASSET_URL', 'http://localhost/static']])) // => '/static' */
function ownAssetPathOf(
  project: ReadonlyMap<string, string>,
): string | undefined {
  const assetUrl = project.get('ASSET_URL') ?? ''
  if (assetUrl.startsWith('/')) return assetUrl
  const usual = addressOf(project.get('APP_URL') || LARAVEL_DEFAULT_URL)
  const assets = addressOf(assetUrl)
  return assets && assets.origin === usual?.origin
    ? assetUrl.slice(assets.origin.length)
    : undefined
}

/** Gives the address of the application's assets on the run's origin, when the project serves them itself; an address elsewhere stays the project's, and so does a path that is right as it is. */
function assetUrlOf(
  project: ReadonlyMap<string, string>,
  origin: string,
): Record<string, string> {
  const own = ownAssetPathOf(project)
  if (own === undefined) return {}
  const path = belowFolder(own, folderOf(project))
  return path === project.get('ASSET_URL')
    ? {}
    : { ASSET_URL: `${origin}${path}` }
}

/** Gives the cookie of the session the whole address of the run, when the project keeps it to the folder of its usual one. */
function sessionPathOf(
  project: ReadonlyMap<string, string>,
): Record<string, string> {
  const path = project.get('SESSION_PATH') ?? ''
  return belowFolder(path, folderOf(project)) === path
    ? {}
    : { SESSION_PATH: '/' }
}

/** What Laravel reads as no domain, and the one name the page is opened under. */
const DOMAINS_THAT_STAY: ReadonlySet<string> = new Set([
  '',
  'null',
  '(null)',
  'localhost',
])

/** Gives the settings of the project that name its usual address, so that they fit the address of the run. */
function movedToOrigin(
  project: ReadonlyMap<string, string>,
  origin: string,
): Record<string, string> {
  const statefulDomains = project.get('SANCTUM_STATEFUL_DOMAINS')
  const sessionDomain = project.get('SESSION_DOMAIN') ?? ''
  return {
    ...assetUrlOf(project, origin),
    ...sessionPathOf(project),
    ...(statefulDomains
      ? {
          SANCTUM_STATEFUL_DOMAINS: `${statefulDomains},${new URL(origin).host}`,
        }
      : {}),
    // A browser drops a cookie of another domain, and the sign-in with it. Laravel reads this word as no domain.
    ...(DOMAINS_THAT_STAY.has(sessionDomain.toLowerCase())
      ? {}
      : { SESSION_DOMAIN: 'null' }),
  }
}

/**
 * Builds the environment of the PHP that serves a Laravel page: PHP's own, the settings that name the page's address, and what the declaration adds.
 *
 * Why it exists: the run serves the application at a free port of `localhost`, and links in pages and mails, the assets, Sanctum's list of domains and the cookie of the session come from settings that name the learner's usual address. A variable of the environment wins over the `.env` file, so nothing of the project is changed.
 * Called by {@link createLaravelServer}.
 *
 * @param input - `inherited`, the editor host environment to filter; `origin`, where the page is opened; `project`, what the application's `.env` file sets ({@link readLaravelEnvFile}); `declared`, the declaration's `phpServer.env`, which wins over everything but the address and the workers.
 * @returns The variables; Codebook's debugger adds its own two.
 * @example buildLaravelEnvironment({ inherited: { PATH: '/usr/bin' }, origin: 'http://localhost:52011', project: new Map(), declared: { QUEUE_CONNECTION: 'sync' } })
 * // => { PATH: '/usr/bin', QUEUE_CONNECTION: 'sync', APP_URL: 'http://localhost:52011', PHP_CLI_SERVER_WORKERS: '4' }
 */
export function buildLaravelEnvironment({
  inherited,
  origin,
  project,
  declared,
}: {
  inherited?: NodeJS.ProcessEnv
  origin: string
  project: ReadonlyMap<string, string>
  declared?: Readonly<Record<string, string>>
}): Record<string, string> {
  return {
    ...buildPhpEnvironment(inherited),
    ...movedToOrigin(project, origin),
    ...declared,
    APP_URL: origin,
    PHP_CLI_SERVER_WORKERS: String(LARAVEL_SERVER_WORKERS),
  }
}
