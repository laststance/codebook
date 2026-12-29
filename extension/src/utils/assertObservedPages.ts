import type { ConfiguredStudy } from '../configuredStudySchemas'

import { namesPages } from './declaresSeveralPages'

/**
 * Checks that a study names the page of each pause exactly when its run declared pages, and that of an operation only when its input was sent.
 *
 * Why it exists: a replay over several pages tells the learner the page of every moment; one pause without a page would read as if it belonged to the page before.
 * Called by {@link validateConfiguredStudyEvidence}, after the format and the declaration were found to go together.
 * @param study - The saved study, without its images.
 * @throws When a pause of a run that names pages has none, when another run's pause, operation or result has one, or when an operation that was never sent has one.
 * @example assertObservedPages({ configuration, observations: [{ …, page: undefined }], operations }) // throws for a run whose operation declares `page`
 */
export function assertObservedPages({
  configuration,
  observations,
  operations = [],
  resultPage,
}: Pick<
  ConfiguredStudy,
  'configuration' | 'observations' | 'operations' | 'resultPage'
>): void {
  const isNamed = namesPages(configuration)
  if (observations.some(({ page }) => (page !== undefined) !== isNamed))
    throw new Error(
      'Every pause of a run that names pages has its page, and no other pause has one.',
    )
  if (
    operations.some(
      ({ page, atMs }) =>
        page !== undefined && (!isNamed || atMs === undefined),
    )
  )
    throw new Error(
      'Only an operation that was sent in a run that names pages has a page.',
    )
  if (resultPage !== undefined && !isNamed)
    throw new Error('Only a run that names pages names the page of its result.')
}
