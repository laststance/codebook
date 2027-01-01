import type { ConfiguredStudy } from '../../configuredStudySchemas'
import { operationsRepositoryConfigSchema } from '../../repositoryConfigSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type { PageRequestsFact } from '../../utils/pageRequestsFact'

import { createOperationsStudy } from './createOperationsStudy'

type Observation = ConfiguredStudy['observations'][number]

/**
 * Builds the shared operations study with eight stops (the most a configuration declares: five more browser stops after operation 4), every observation holding the given fact, as format 26. Used by the tests of how large such a study gets.
 * @param fact - The fact each of the eight observations holds.
 * @returns A decodable demonstrated format 26 study with eight observations.
 * @example eightStopStudy(longestPageRequestsFact()).observations.length // => 8
 */
export function eightStopStudy(fact: PageRequestsFact): ConfiguredStudy {
  const study = createOperationsStudy()
  const base = study.configuration
  if (base.version !== 3) throw new Error('expected a version 3 study')
  const browserStop = base.additionalStops![1]!
  const configuration = operationsRepositoryConfigSchema.parse({
    ...base,
    additionalStops: [
      ...base.additionalStops!,
      ...Array.from({ length: 5 }, () => browserStop),
    ],
  })
  const finalBrowser = study.observations[2]!
  const finalCapture = study.captures.find(
    (capture) => capture.snapshotId === finalBrowser.id,
  )!
  const extra: Observation[] = Array.from({ length: 5 }, (_, index) => {
    const generation = 3 + index
    const id = `browser-session:${generation}`
    return {
      ...finalBrowser,
      id,
      pause: { ...finalBrowser.pause, generation },
      elapsedMs: 6_100 + index * 100,
      capturedAt: `2026-09-20T00:00:06.${String(index + 1)}00Z`,
      snapshotUri: `codebook://${study.instanceId}/runs/${study.runId}/snapshots/browser-session%3A${generation}`,
      declaredIndex: 3 + index,
      executionIndex: 3 + index,
      interpretations: [],
    }
  })
  const observations = [...study.observations, ...extra].map((observation) => ({
    ...observation,
    pageRequests: fact,
  }))
  const after = study.captures.filter((capture) => capture.phase === 'after')
  return {
    ...study,
    version: 26,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    operation: {
      ...study.operation!,
      continuedPause: observations.at(-1)!.pause,
    },
    observations,
    captures: [
      ...study.captures.filter((capture) => capture.phase !== 'after'),
      ...extra.map((observation) => ({
        ...finalCapture,
        snapshotId: observation.id,
      })),
      ...after,
    ],
  }
}
