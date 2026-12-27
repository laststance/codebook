import { PHP_TEST_PROFILE } from '../constants'
import type { PhpTestConfiguration } from '../phpTestConfigSchemas'

import { prepareNodeServerStudy } from './prepareNodeServerStudy'

/**
 * Pins a `php-test` run's declared stops to the retained article before anything of the project runs.
 * Called by `StudyService` first.
 * @param configuration - The parsed declaration.
 * @param books - The workspace's articles.
 * @param control - The preparation's cancellation and deadline.
 * @param now - The clock.
 * @returns The declaration with its hash and the pinned article node.
 * @example const prepared = await preparePhpTestStudy(configuration, books, control)
 */
export function preparePhpTestStudy(
  configuration: PhpTestConfiguration,
  books: Parameters<typeof prepareNodeServerStudy>[1],
  control: Parameters<typeof prepareNodeServerStudy>[2],
  now = Date.now,
) {
  return prepareNodeServerStudy(
    configuration,
    books,
    control,
    now,
    'PHP test',
    PHP_TEST_PROFILE,
  )
}
