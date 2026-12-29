import type { ConfiguredStudy } from '../../configuredStudySchemas'
import { operationsRepositoryConfigSchema } from '../../repositoryConfigSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'

import { severalPagesStudy } from './severalPagesStudy'

/**
 * The study of {@link severalPagesStudy} whose last operation opens the list's address instead of pressing a button: its server stop pauses in the project's proxy, and the application sends the visitor to the sign-in page.
 * @returns A decodable format 35 study.
 * @example guardedVisitStudy().operations?.[3]?.redirects // => [{ status: 307, from: '/reception/bookings', to: '/sign-in' }]
 */
export function guardedVisitStudy(): ConfiguredStudy {
  const study = severalPagesStudy()
  if (study.configuration.version !== 3)
    throw new Error('The study has no operations.')
  const configuration = operationsRepositoryConfigSchema.parse({
    ...study.configuration,
    additionalStops: study.configuration.additionalStops!.map((stop) =>
      stop.participant === 'server' ? { ...stop, runsIn: 'proxy' } : stop,
    ),
    operations: study.configuration.operations!.map((operation, index) =>
      index === 3
        ? { kind: 'open', title: 'Open the list', path: '/reception/bookings' }
        : operation,
    ),
  })
  return {
    ...study,
    version: 35,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    observations: study.observations.map((observation) =>
      observation.participant === 'server'
        ? {
            ...observation,
            execution: 'proxy' as const,
            attribution: 'after-operation' as const,
            operationIndex: 4,
            page: {
              path: '/reception/bookings',
              route: '/reception/bookings',
              basis: 'navigation' as const,
            },
          }
        : observation,
    ),
    operations: study.operations!.map((record, index) =>
      index === 3
        ? {
            ...record,
            kind: 'open' as const,
            title: 'Open the list',
            valueCheck: 'n/a' as const,
            redirects: [
              { status: 307, from: '/reception/bookings', to: '/sign-in' },
            ],
          }
        : record,
    ),
  }
}
