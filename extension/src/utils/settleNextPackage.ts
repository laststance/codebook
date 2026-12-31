import { resolve } from 'node:path'

import { NEXT_DEFAULT_PAGE_EXTENSIONS } from '../constants'
import { nextRefusal } from '../nextRefusals'

import { devScriptBundlerOf, type NextBundler } from './devScriptBundlerOf'
import { findNextRouteFolder } from './findNextRouteFolder'
import { isInsideFolder } from './isInsideFolder'
import { type DeclaredNextRun, nextBundlerOf } from './nextBundlerOf'
import {
  defaultNextBuildFolder,
  nextVersionRefusal,
} from './nextVersionSupport'
import { readNextDevScript } from './readNextDevPreparation'
import { readNextRouterKind } from './readNextRouterKind'
import { readNextSettings, type NextSettings } from './readNextSettings'
import { readNextInstallation } from './readRepositoryAdapterReadiness'
import { redactNextEntryPath } from './redactNextEntryPath'
import {
  withNextSettings,
  type ResolvedNextPackage,
} from './resolveNextPackage'

/** What {@link settleNextPackage} needs of the run that starts. */
type SettleNextPackageRequest = {
  nextPackage: ResolvedNextPackage
  /** What the run declares, which can keep it on webpack. */
  run: DeclaredNextRun
  /** The Node the run uses. */
  node: string
  signal: AbortSignal
  /** Journals what was read, for the run's evidence. */
  record: (type: string, detail: unknown) => unknown
}

/**
 * Completes the resolved Next app with the bundler of the run and the project's own settings, and refuses the ones a browser run cannot serve while nothing has started yet.
 *
 * Why it exists: every reader of the build needs the folder and the page extensions of this project and this Next version, and a learner whose project sets `basePath` should hear it before a server starts, not after. Called by {@link ConfiguredBrowserRun} at the start of preparation, right after the app is resolved.
 * @param request - The resolved app, what the run declares, the run's Node, its cancellation and its journal.
 * @returns The app with its bundler, its build folder and page extensions; Next's defaults for the installed version when the settings could not be read, or when the version is one the workspace check refuses next.
 * @throws `NEXT_UNSUPPORTED_SETTING` with `details.sideEffects` `none` for a `basePath`, for `i18n` routing in an app with a Pages folder, for a `distDir` outside the app's folder, and for a run that needs webpack where Next has none; the abort reason when the run is cancelled.
 * @example (await settleNextPackage({ nextPackage, run, node, signal, record })).buildFolder // => '.next' for Next 15
 */
export async function settleNextPackage(
  request: SettleNextPackageRequest,
): Promise<ResolvedNextPackage> {
  const { nextPackage, run, record } = request
  const { version } = await readNextInstallation(
    nextPackage.packageRoot,
    nextPackage.nextFolder,
  )
  const own = devScriptBundlerOf(
    await readNextDevScript(nextPackage.packageRoot),
    version,
  )
  const asItsAuthorStartsIt = await settledWith(request, version, own)
  const { nextBundler: ofItsAuthor = own } = asItsAuthorStartsIt.settled
  const chosen = await nextBundlerOf(
    ofItsAuthor,
    asItsAuthorStartsIt.settled,
    run,
  )
  // The settings can depend on the bundler, so another one than the project's own reads them again.
  const { settled, source } =
    chosen.bundler === ofItsAuthor.bundler
      ? asItsAuthorStartsIt
      : await settledWith(request, version, chosen)
  record('next.bundler', { bundler: chosen.bundler, reason: chosen.reason })
  record('next.settings', {
    ...(version === undefined ? {} : { version }),
    source,
    buildFolder: settled.buildFolder,
    pageExtensions: settled.pageExtensions,
  })
  return settled
}

/** Reads the project's settings as Next does when it starts with a bundler, and completes the app with them. Called by {@link settleNextPackage}. */
async function settledWith(
  { nextPackage, node, signal }: SettleNextPackageRequest,
  version: string | undefined,
  nextBundler: NextBundler,
): Promise<{
  settled: ResolvedNextPackage
  source: 'next.config' | 'defaults'
}> {
  // The code of a project whose Next cannot run anyway is not run.
  const settings =
    nextVersionRefusal(version) === undefined
      ? await readNextSettings(nextPackage, node, signal, nextBundler)
      : undefined
  if (settings)
    await refuseUnsupportedSettings(settings, version, nextPackage.packageRoot)
  return {
    settled: {
      ...withNextSettings(
        nextPackage,
        settings ?? {
          buildFolder: defaultNextBuildFolder(version),
          pageExtensions: NEXT_DEFAULT_PAGE_EXTENSIONS,
        },
      ),
      ...(version !== undefined && { nextVersion: version }),
      nextBundler: settings
        ? bundlerAfterSettings(nextBundler, settings)
        : nextBundler,
      sourceFolder: await sourceFolderOf(nextPackage.packageRoot),
    },
    source: settings ? 'next.config' : 'defaults',
  }
}

/** What a configuration that switches to another bundler adds to the reason of the run's. */
const SWITCHED_TO = {
  webpack: "The project's next.config then switches to webpack.",
  Rspack:
    "The project's next.config then switches to Rspack, whose build Codebook reads as one of webpack.",
} as const

/**
 * Gives the bundler that builds once Next has read the project's configuration: `withRspack` switches there, and the option stays the one of the author's own start, because `next-rspack` ends a start that names another bundler.
 *
 * Rspack writes its modules, their maps and the lists of its chunks in webpack's form, and a stop in the page, in a Server Component and in a Server Action is sealed from them (measured with `next-rspack` 15.5.9 and 16.5.3).
 * Called by {@link settleNextPackage}'s reading of the settings.
 * @example bundlerAfterSettings({ bundler: 'turbopack', reason: '…' }, { bundler: 'Rspack', … }).bundler // => 'webpack'
 */
function bundlerAfterSettings(
  asked: NextBundler,
  { bundler: built }: NextSettings,
): NextBundler {
  const isSwitched =
    built === 'Rspack' || (built === 'webpack' && asked.bundler === 'turbopack')
  return isSwitched
    ? {
        ...asked,
        bundler: 'webpack',
        reason: `${asked.reason} ${SWITCHED_TO[built]}`,
      }
    : asked
}

/** Says where Next looks for the project's proxy: beside the folder of a router, which stands in the package root or in `src`; the Pages Router's decides where each has its own place, which Next 15.4 and older allow. Called by {@link settleNextPackage}. @example await sourceFolderOf('/repo') // => 'src' for a project with src/app */
async function sourceFolderOf(packageRoot: string): Promise<'' | 'src'> {
  const folder =
    (await findNextRouteFolder(packageRoot, 'pages')) ??
    (await findNextRouteFolder(packageRoot, 'app'))
  return folder?.startsWith('src/') ? 'src' : ''
}

/**
 * Refuses the settings a browser run cannot serve, all of them named at once; called by {@link settleNextPackage}.
 * @param settings - What the project's configuration says.
 * @param version - The installed Next version, when read.
 * @param packageRoot - The app's folder, whose Pages folder decides whether `i18n` routing applies.
 * @throws `NEXT_UNSUPPORTED_SETTING` naming each setting.
 * @example await refuseUnsupportedSettings({ buildFolder: '.next', pageExtensions: ['tsx'], basePath: '/docs', hasI18n: false, bundler: 'webpack' }, '15.5.31', '/repo') // throws, naming basePath (/docs)
 */
async function refuseUnsupportedSettings(
  settings: NextSettings,
  version: string | undefined,
  packageRoot: string,
): Promise<void> {
  const found: string[] = []
  if (settings.basePath !== undefined)
    found.push(`basePath (${redactNextEntryPath(settings.basePath)})`)
  // `i18n` is a setting of the Pages Router alone: an app without Pages routes is served as if it were absent.
  if (settings.hasI18n && (await readNextRouterKind(packageRoot)) !== 'app')
    found.push('i18n routing')
  // Build files are read below the app's folder only.
  if (!isInsideFolder(packageRoot, resolve(packageRoot, settings.buildFolder)))
    found.push('a distDir that is no folder inside the app')
  if (found.length === 0) return
  throw nextRefusal(
    'NEXT_UNSUPPORTED_SETTING',
    `This Next ${version ?? '(version unread)'} project sets ${found.join(' and ')} in its next.config. Codebook's browser run does not support that, so nothing was started; choose another page or project, or a local branch without the setting.`,
    { details: { sideEffects: 'none' } },
  )
}
