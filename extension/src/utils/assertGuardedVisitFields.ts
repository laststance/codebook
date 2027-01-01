import type { ConfiguredStudy } from '../configuredStudySchemas'
import { GUARDED_VISIT_STUDY_VERSION } from '../constants'

import { afterOperationOf } from './afterOperationOf'
import { configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { namesPages } from './declaresSeveralPages'
import { stopOfObservation } from './stopOfObservation'

/**
 * Checks what only format 35 keeps: an operation that opens an address, a stop in the project's proxy with its pause, and the redirects of a visit.
 *
 * Why it exists: a Codebook that knows formats up to 34 refuses these fields, so a study of an older format that holds one was changed; and a redirect told of a visit that was never sent, or a pause in the proxy at a stop that names no page, would be shown as observed.
 * Called by {@link validateConfiguredStudyEvidence}, after the format and the declaration were found to go together.
 * @param study - The saved study, without its images.
 * @throws When a run that names no page is saved in this format, an older format holds one of them, an operation that was never sent has redirects, a page known by its route names none, a pause in the proxy belongs to a stop without a page, or a stop in the proxy has a pause elsewhere.
 * @example assertGuardedVisitFields({ version: 34, configuration, observations: [], operations: [{ …, redirects: [{ status: 307 }] }] }) // throws
 */
export function assertGuardedVisitFields(
  study: Pick<
    ConfiguredStudy,
    'version' | 'configuration' | 'observations' | 'operations'
  >,
): void {
  const { version, configuration, observations, operations = [] } = study
  if (version === GUARDED_VISIT_STUDY_VERSION && !namesPages(configuration))
    throw new Error(
      'Only a run that names a page or opens an address is saved in format 35.',
    )
  if (
    observations.some(
      ({ execution, page }) =>
        page?.basis === 'route' &&
        page.route === undefined &&
        execution !== 'proxy',
    )
  )
    throw new Error('A page that Next rendered is known by its route.')
  const stops = configuredStops(configuration)
  if (
    observations.some(({ execution }, position) => {
      const stop = stopOfObservation(observations, stops, position)
      return (
        stop !== undefined &&
        'runsIn' in stop &&
        stop.runsIn === 'proxy' &&
        execution !== 'proxy'
      )
    })
  )
    throw new Error(
      "A stop that runs in the project's proxy pauses in no other code.",
    )
  const guardStops = observations.flatMap(({ execution }, position) =>
    execution === 'proxy'
      ? [stopOfObservation(observations, stops, position)]
      : [],
  )
  const isHeld =
    guardStops.length > 0 ||
    operations.some(({ redirects }) => redirects !== undefined) ||
    stops.some((stop) => 'runsIn' in stop && stop.runsIn !== undefined) ||
    ('operations' in configuration &&
      declaredOperationsOf(configuration).some(({ kind }) => kind === 'open'))
  if (!isHeld) return
  if (version !== GUARDED_VISIT_STUDY_VERSION)
    throw new Error(
      "Only a study of format 35 keeps an opened address, a redirect or a stop in the project's proxy.",
    )
  if (
    operations.some(
      ({ redirects, atMs }) => redirects !== undefined && atMs === undefined,
    )
  )
    throw new Error('Only an operation that was sent has redirects.')
  if (
    guardStops.some(
      (stop) =>
        !stop ||
        // At the load of the first page that page is the one.
        (afterOperationOf(stop) !== 0 &&
          (!('page' in stop) || stop.page === undefined)),
    )
  )
    throw new Error(
      'A pause in the proxy belongs to a stop that names the page it guards.',
    )
}
