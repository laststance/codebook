import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import type { ConfiguredStop } from './configuredStops'
import { guardNameOf } from './guardNameOf'
import { mostSpecificNextRouteOf } from './mostSpecificNextRouteOf'
import type { NextPage } from './nextPagesOf'
import { isNextBeforeModuleLists } from './nextVersionSupport'
import { redactNextEntryPath } from './redactNextEntryPath'
import type { ResolvedNextPackage } from './resolveNextPackage'

/** What of an application and a run decides whether it still needs webpack; gathered by {@link nextBundlerOf}. */
export type NextRunFacts = Readonly<{
  nextPackage: Pick<
    ResolvedNextPackage,
    'nextVersion' | 'pageExtensions' | 'sourceFolder' | 'toPackageRelative'
  >
  /** The Pages Router's folder, relative to the application's; absent without one. */
  pagesFolder: string | undefined
  /** The application's pages, read only where it has both routers and few enough of them. */
  pages: readonly NextPage[]
  /** Whether the application has the Pages Router and no App Router. */
  hasPagesRouterAlone: boolean
  /** The run's configuration; absent where no run is declared yet (`codebook_status`, a sign-in). */
  configuration?: RetainedRepositoryConfiguration
  stops: readonly ConfiguredStop[]
  /** The files of the declared stops that lie in a workspace library. */
  libraryStopFiles: readonly string[]
}>

/** One form of a run that Codebook follows on webpack alone. */
type FormOnWebpack = Readonly<{
  /** Its name in the error's `details`. */
  id: string
  /** Its name in the help and the README. */
  name: string
  /** Says what of a run has this form, as the end of a sentence; nothing for a run without it. */
  foundIn: (facts: NextRunFacts) => string | undefined
  /** What to declare in its place, as whole sentences. */
  instead: string
}>

const FROM_SOURCE =
  'or explain the code from its source and say that it was not observed.'

/** Finds the first stop with a form and says where it stands. Called by the entries of {@link FORMS_ON_WEBPACK}. @example stopWhere(facts, ({ runsIn }) => runsIn === 'proxy', "runs in the project's proxy") // => "the stop at proxy.ts:12 runs in the project's proxy" */
function stopWhere(
  { stops }: NextRunFacts,
  hasForm: (stop: ConfiguredStop) => boolean,
  says: string,
): string | undefined {
  const stop = stops.find(hasForm)
  return stop && `the stop at ${stop.source.path}:${stop.source.line} ${says}`
}

/** Whether a stop stands in the project's proxy or middleware, by its declaration or its file. @example isInGuard(facts, stop) // => true for a stop in middleware.ts */
function isInGuard(
  { nextPackage }: NextRunFacts,
  stop: ConfiguredStop,
): boolean {
  if ('runsIn' in stop && stop.runsIn !== undefined) return true
  const file = nextPackage.toPackageRelative(stop.source.path)
  return file !== undefined && guardNameOf(file, nextPackage) !== undefined
}

/** Whether a stop stands in a file of the Pages Router, an API route included. @example isInPagesFolder(facts, stop) // => true for a stop in pages/orders.tsx */
function isInPagesFolder(
  { nextPackage, pagesFolder }: NextRunFacts,
  stop: ConfiguredStop,
): boolean {
  const file = nextPackage.toPackageRelative(stop.source.path)
  return (
    pagesFolder !== undefined && file?.startsWith(`${pagesFolder}/`) === true
  )
}

/** Names the first address of a run that a page of the Pages Router answers: the entry page, then the page of each stop. @example pagesRouterAddressIn(facts) // => '/orders' */
function pagesRouterAddressIn({
  configuration,
  stops,
  pages,
}: NextRunFacts): string | undefined {
  const routes = pages.map(({ route, router }) => [route, router] as const)
  if (!configuration) return undefined
  return [
    configuration.entryPath ?? '/',
    ...stops.flatMap((stop) =>
      'page' in stop && typeof stop.page === 'string' ? [stop.page] : [],
    ),
  ].find((address) => mostSpecificNextRouteOf(routes, address) === 'pages')
}

/** Says what of a run belongs to the Pages Router. Called by its entry of {@link FORMS_ON_WEBPACK}. */
function pagesRouterIn(facts: NextRunFacts): string | undefined {
  if (facts.hasPagesRouterAlone) return 'the application has the Pages Router'
  const stop = stopWhere(
    facts,
    (candidate) => isInPagesFolder(facts, candidate),
    'belongs to the Pages Router',
  )
  const address = pagesRouterAddressIn(facts)
  return (
    stop ??
    (address && `the Pages Router serves ${redactNextEntryPath(address)}`)
  )
}

/**
 * The forms of a run that Codebook follows on webpack alone, for as long as Next takes it. This is the one place that knows them: the choice of the bundler, the refusals, the help and the README read this table.
 *
 * An entry goes away with the part of Codebook that follows its form on Turbopack; without entries the table goes away too.
 * Read by {@link nextBundlerOf} in this order, so the first entry a run meets is the one it is told.
 * @example FORMS_ON_WEBPACK.map(({ id }) => id) // => ['next-below-15-5', 'configuration-version', …]
 */
export const FORMS_ON_WEBPACK: readonly FormOnWebpack[] = [
  {
    id: 'next-below-15-5',
    name: 'Next before version 15.5',
    foundIn: ({ nextPackage: { nextVersion } }) =>
      isNextBeforeModuleLists(nextVersion)
        ? `Next ${nextVersion} is installed, and Codebook follows Turbopack from Next 15.5 on`
        : undefined,
    instead: `Nothing in the configuration changes that: ask the learner whether to upgrade Next, ${FROM_SOURCE}`,
  },
  {
    id: 'configuration-version',
    name: 'a configuration of version 1 or 2',
    foundIn: ({ configuration }) =>
      configuration && configuration.version !== 3
        ? `the configuration has version ${configuration.version}`
        : undefined,
    instead:
      'Declare configuration version 3, whose operations take the place of action, and start once more.',
  },
  {
    id: 'library',
    name: 'a run that declares library',
    foundIn: ({ configuration }) =>
      configuration &&
      'library' in configuration &&
      configuration.library !== undefined
        ? 'the configuration declares library'
        : undefined,
    instead:
      'Leave library out and start once more: the application then runs its installed copy of the library, so say that to the learner.',
  },
  {
    id: 'library-stop',
    name: 'a stop in a workspace library',
    foundIn: (facts) =>
      stopWhere(
        facts,
        ({ source }) => facts.libraryStopFiles.includes(source.path),
        'lies in a workspace library',
      ),
    instead:
      "Put the stop in the application's own folder, in the code that uses the library, and start once more.",
  },
  {
    id: 'proxy',
    name: 'a stop in proxy or middleware',
    foundIn: (facts) =>
      stopWhere(
        facts,
        (stop) => isInGuard(facts, stop),
        "runs in the project's proxy or middleware",
      ),
    instead: `Put the stop in the page that the visit leads to and start once more, ${FROM_SOURCE}`,
  },
  {
    id: 'pages-router',
    name: 'the Pages Router',
    foundIn: pagesRouterIn,
    instead: `Choose a page of the App Router when one serves the question and start once more, ${FROM_SOURCE}`,
  },
]
