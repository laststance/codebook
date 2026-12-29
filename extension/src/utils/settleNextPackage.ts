import { resolve } from 'node:path'

import { NEXT_DEFAULT_PAGE_EXTENSIONS } from '../constants'
import { nextRefusal } from '../nextRefusals'

import { findNextRouteFolder } from './findNextRouteFolder'
import { isInsideFolder } from './isInsideFolder'
import {
  defaultNextBuildFolder,
  nextVersionRefusal,
} from './nextVersionSupport'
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
  /** The Node the run uses. */
  node: string
  signal: AbortSignal
  /** Journals what was read, for the run's evidence. */
  record: (type: string, detail: unknown) => unknown
}

/**
 * Completes the resolved Next app with the project's own settings, and refuses the ones a browser run cannot serve while nothing has started yet.
 *
 * Why it exists: every reader of the build needs the folder and the page extensions of this project and this Next version, and a learner whose project sets `basePath` should hear it before a server starts, not after. Called by {@link ConfiguredBrowserRun} at the start of preparation, right after the app is resolved.
 * @param request - The resolved app, the run's Node, its cancellation and its journal.
 * @returns The app with its build folder and page extensions; Next's defaults for the installed version when the settings could not be read, or when the version is one the workspace check refuses next.
 * @throws `NEXT_UNSUPPORTED_SETTING` with `details.sideEffects` `none` for a `basePath`, for `i18n` routing in an app with a Pages folder, and for a `distDir` outside the app's folder; the abort reason when the run is cancelled.
 * @example (await settleNextPackage({ nextPackage, node, signal, record })).buildFolder // => '.next' for Next 15
 */
export async function settleNextPackage(
  request: SettleNextPackageRequest,
): Promise<ResolvedNextPackage> {
  const { nextPackage, node, signal, record } = request
  const { version } = await readNextInstallation(
    nextPackage.packageRoot,
    nextPackage.nextFolder,
  )
  // The code of a project whose Next cannot run anyway is not run.
  const settings =
    nextVersionRefusal(version) === undefined
      ? await readNextSettings(nextPackage, node, signal)
      : undefined
  if (settings)
    await refuseUnsupportedSettings(settings, version, nextPackage.packageRoot)
  const settled = {
    ...withNextSettings(
      nextPackage,
      settings ?? {
        buildFolder: defaultNextBuildFolder(version),
        pageExtensions: NEXT_DEFAULT_PAGE_EXTENSIONS,
      },
    ),
    ...(version !== undefined && { nextVersion: version }),
    sourceFolder: await sourceFolderOf(nextPackage.packageRoot),
  }
  record('next.settings', {
    ...(version === undefined ? {} : { version }),
    source: settings ? 'next.config' : 'defaults',
    buildFolder: settled.buildFolder,
    pageExtensions: settled.pageExtensions,
  })
  return settled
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
 * @example await refuseUnsupportedSettings({ buildFolder: '.next', pageExtensions: ['tsx'], basePath: '/docs', hasI18n: false }, '15.5.31', '/repo') // throws, naming basePath (/docs)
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
