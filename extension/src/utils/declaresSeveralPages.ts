import {
  OPERATION_LIMIT_BEFORE_SEVERAL_PAGES,
  OPERATIONS_CONFIG_VERSION,
} from '../constants'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import { configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { declaresLaravelPage } from './declaresLaravelPage'

/**
 * Says whether a stop or an operation of a run names the page it belongs to, a stop the project's proxy, or an operation opens an address, so that the run follows the learner's path over several pages.
 * Called by {@link declaresSeveralPages}, and by {@link ConfiguredBrowserRun} to decide whether it watches where the page goes.
 * @param configuration - The run's configuration, of any version.
 * @returns `true` when a stop or an operation of a version 3 configuration declares `page`, a stop `runsIn`, or an operation is an `open`.
 * @example namesPages({ version: 3, operations: [{ kind: 'click', …, page: '/orders' }], … }) // => true
 */
export function namesPages(
  configuration: RetainedRepositoryConfiguration,
): boolean {
  if (configuration.version !== OPERATIONS_CONFIG_VERSION) return false
  const operations = declaredOperationsOf(configuration)
  return (
    operations.some(({ kind }) => kind === 'open') ||
    [...configuredStops(configuration), ...operations].some(
      (declared) =>
        ('page' in declared && declared.page !== undefined) ||
        ('runsIn' in declared && declared.runsIn !== undefined),
    )
  )
}

/**
 * Says whether a run's configuration holds what a Codebook before API 1.76 refuses to read: a `page`, or more operations than it knew. That decides that its study is saved in format 34.
 * Called by {@link studyFormatOfEvidence} and the readers of format 34.
 * @param configuration - The run's configuration, of any version.
 * @returns `true` for a version 3 configuration with a `page` or with nine operations and more; `false` for a `laravel-dev` one, which accepts neither.
 * @example declaresSeveralPages({ version: 3, operations: nineClicks, … }) // => true
 */
export function declaresSeveralPages(
  configuration: RetainedRepositoryConfiguration,
): boolean {
  if (
    configuration.version !== OPERATIONS_CONFIG_VERSION ||
    declaresLaravelPage(configuration)
  )
    return false
  return (
    namesPages(configuration) ||
    declaredOperationsOf(configuration).length >
      OPERATION_LIMIT_BEFORE_SEVERAL_PAGES
  )
}
