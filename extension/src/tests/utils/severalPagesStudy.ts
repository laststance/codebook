import type {
  ConfiguredStudy,
  ObservedPage,
} from '../../configuredStudySchemas'
import { operationsRepositoryConfigSchema } from '../../repositoryConfigSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'

import { typedTextStudy } from './typedTextStudy'

/** The pages of the three pauses of {@link severalPagesStudy}: the form as the browser showed it, the list as Next rendered it, and the list the page had asked for. */
export const PAUSE_PAGES: readonly ObservedPage[] = [
  { path: '/reception/bookings/create', basis: 'address' },
  { route: '/reception/bookings', basis: 'route' },
  {
    path: '/reception/bookings',
    route: '/reception/bookings',
    basis: 'navigation',
  },
]

/**
 * The complete four-operation study whose last two stops lie in the page its last press opens. Its second operation types key by key, which format 34 holds as well.
 * @returns A decodable format 34 study, inert as {@link typedTextStudy}'s.
 * @example severalPagesStudy().observations[1]?.page // => { route: '/reception/bookings', basis: 'route' }
 */
export function severalPagesStudy(): ConfiguredStudy {
  const study = typedTextStudy()
  if (study.configuration.version !== 3)
    throw new Error('The study has no operations.')
  const configuration = operationsRepositoryConfigSchema.parse({
    ...study.configuration,
    additionalStops: study.configuration.additionalStops!.map((stop) => ({
      ...stop,
      page: '/reception/bookings',
    })),
  })
  return {
    ...study,
    version: 34,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    observations: study.observations.map((observation, index) => ({
      ...observation,
      page: PAUSE_PAGES[index]!,
    })),
    operations: study.operations!.map((record) => ({
      ...record,
      page: '/reception/bookings/create',
    })),
  }
}
