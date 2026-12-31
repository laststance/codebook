import { nextRefusal } from '../nextRefusals'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import { configuredStops } from './configuredStops'
import { devScriptBundlerOf, type NextBundler } from './devScriptBundlerOf'
import { findNextRouteFolder } from './findNextRouteFolder'
import { FORMS_ON_WEBPACK, type NextRunFacts } from './formsOnWebpack'
import { nextPagesOf } from './nextPagesOf'
import { startsNextWithTurbopack, takesWebpack } from './nextVersionSupport'
import { readNextDevScript } from './readNextDevPreparation'
import type { ResolvedNextPackage } from './resolveNextPackage'

/** What a run declares that can keep it on webpack; nothing is declared yet for `codebook_status` and for a sign-in. */
export type DeclaredNextRun = Readonly<{
  configuration: RetainedRepositoryConfiguration
  /** The files of the declared stops that lie in a workspace library. */
  libraryStopFiles: readonly string[]
}>

/** Why a run uses webpack although the application's own start uses Turbopack. */
type KeptOnWebpack = {
  id: string
  /** The end of a sentence that names what keeps it. */
  found: string
  /** What to declare in its place, as whole sentences. */
  instead: string
}

/** The application whose bundler is asked for. */
type AppOfRun = Pick<
  ResolvedNextPackage,
  | 'packageRoot'
  | 'nextVersion'
  | 'pageExtensions'
  | 'sourceFolder'
  | 'toPackageRelative'
>

/**
 * Says with which bundler a run starts Next: the one of the application's own `dev` script, unless the run has a form that Codebook follows on webpack alone ({@link FORMS_ON_WEBPACK}).
 *
 * Why it exists: one answer, given before anything starts, for the start, the run resource, the journal, the refusals, `codebook_status` and a sign-in.
 * Called by {@link settleNextPackage} for a run and by {@link nextBundlerOfApp} where none is declared.
 * @param own - The bundler of the application's own start ({@link devScriptBundlerOf}).
 * @param app - The application.
 * @param run - What the run declares; absent where no run is declared yet.
 * @returns The bundler with its reason. `instead` is there when a form alone chose webpack: what to declare for a run on Turbopack.
 * @throws `NEXT_UNSUPPORTED_SETTING` with `details.reason` `needs-webpack` for such a form in an application whose Next takes no webpack any more; nothing has started.
 * @example
 * await nextBundlerOf(own, app, { configuration, libraryStopFiles: [] })
 * // => { bundler: 'webpack', option: '--webpack', reason: "The dev script runs `next dev --turbopack`. Codebook still needs webpack here: the stop at proxy.ts:12 runs in the project's proxy or middleware.", instead: 'Put the stop in …' }
 */
export async function nextBundlerOf(
  own: NextBundler,
  app: AppOfRun,
  run?: DeclaredNextRun,
): Promise<NextBundler> {
  if (own.bundler === 'webpack') return own
  const facts = await factsOf(app, run)
  for (const { id, foundIn, instead } of FORMS_ON_WEBPACK) {
    const found = foundIn(facts)
    if (found) return onWebpack(own, app.nextVersion, { id, found, instead })
  }
  return own
}

/**
 * Says with which bundler an application starts where no run is declared: the one of its own `dev` script, or webpack where the application itself still needs it.
 * Called by {@link readNextBundlerReadiness} for `codebook_status`, and by the Next adapter for the server of a sign-in, which has no settled application.
 * @param app - The resolved application.
 * @param version - Its installed `next` version, when read.
 * @returns The bundler with its reason, as {@link nextBundlerOf} gives it.
 * @throws What {@link nextBundlerOf} throws.
 * @example (await nextBundlerOfApp(rootNextPackage('/repo'), '16.5.3')).bundler // => 'turbopack' for "next dev"
 */
export async function nextBundlerOfApp(
  app: ResolvedNextPackage,
  version: string | undefined,
): Promise<NextBundler> {
  return nextBundlerOf(
    devScriptBundlerOf(await readNextDevScript(app.packageRoot), version),
    { ...app, ...(version !== undefined && { nextVersion: version }) },
  )
}

/**
 * Gives the bundler of a run that something keeps on webpack, or refuses the run where Next has no webpack any more.
 * Called by {@link nextBundlerOf} for a form of the table.
 * @param own - The bundler of the application's own start, whose reason stays the first sentence.
 * @param version - The installed `next` version, when read.
 * @param kept - What keeps the run on webpack.
 * @returns The bundler `webpack`, with the option this version needs for it.
 * @throws `NEXT_UNSUPPORTED_SETTING` with `details.reason` `needs-webpack`.
 * @example onWebpack(own, '16.5.3', { id: 'library', found: 'the configuration declares library', instead: 'Leave library out …' }).option // => '--webpack'
 */
function onWebpack(
  own: NextBundler,
  version: string | undefined,
  { id, found, instead }: KeptOnWebpack,
): NextBundler {
  if (!takesWebpack(version))
    throw nextRefusal(
      'NEXT_UNSUPPORTED_SETTING',
      `Codebook still needs webpack here: ${found}. Next ${version} takes no webpack any more.`,
      {
        details: { reason: 'needs-webpack', form: id, sideEffects: 'none' },
        recovery: `${instead} Nothing was started: no server, no browser and no input (details.sideEffects is none). See codebook://help/repository-browser#NEXT_UNSUPPORTED_SETTING.`,
      },
    )
  return {
    bundler: 'webpack',
    ...(startsNextWithTurbopack(version) ? { option: '--webpack' } : {}),
    reason: `${own.reason} Codebook still needs webpack here: ${found}.`,
    instead,
  }
}

/** Gathers what {@link FORMS_ON_WEBPACK} judges. The pages are read only where the files alone do not say which router serves an address. Called by {@link nextBundlerOf}. */
async function factsOf(
  app: AppOfRun,
  run: DeclaredNextRun | undefined,
): Promise<NextRunFacts> {
  const [appFolder, pagesFolder] = await Promise.all([
    findNextRouteFolder(app.packageRoot, 'app'),
    findNextRouteFolder(app.packageRoot, 'pages'),
  ])
  const ofApp = {
    nextPackage: app,
    pagesFolder,
    hasPagesRouterAlone: pagesFolder !== undefined && appFolder === undefined,
  }
  if (!run) return { ...ofApp, pages: [], stops: [], libraryStopFiles: [] }
  const pages =
    appFolder && pagesFolder
      ? await nextPagesOf(app.packageRoot, app.pageExtensions)
      : undefined
  return {
    ...ofApp,
    ...run,
    // An application with more pages than Codebook lists is judged by the files of its stops alone.
    pages: pages ?? [],
    stops: configuredStops(run.configuration),
  }
}
