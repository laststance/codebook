import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import type { ConfiguredStop } from './configuredStops'
import { isNextBeforeModuleLists } from './nextVersionSupport'
import type { ResolvedNextPackage } from './resolveNextPackage'

/** What of an application and a run decides whether it still needs webpack; gathered by {@link nextBundlerOf}. */
export type NextRunFacts = Readonly<{
  nextPackage: Pick<ResolvedNextPackage, 'nextVersion'>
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
    foundIn: ({ stops, libraryStopFiles }) => {
      const stop = stops.find(({ source }) =>
        libraryStopFiles.includes(source.path),
      )
      return (
        stop &&
        `the stop at ${stop.source.path}:${stop.source.line} lies in a workspace library`
      )
    },
    instead:
      "Put the stop in the application's own folder, in the code that uses the library, and start once more.",
  },
]
