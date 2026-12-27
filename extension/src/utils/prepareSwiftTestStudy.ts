import { SWIFT_TEST_PROFILE } from '../constants'
import type { RepositoryBookStore } from '../repositoryBook'
import type { SwiftTestConfiguration } from '../swiftTestConfigSchemas'

import {
  prepareNodeServerStudy,
  type StudyPreparationControl,
} from './prepareNodeServerStudy'

/**
 * Pins a `swift-test` run's declared stops to the retained article before anything of the project runs.
 * Called by `StudyService` first.
 * @param configuration - The parsed declaration.
 * @param books - The workspace's articles.
 * @param control - The preparation's cancellation and deadline.
 * @param now - The clock.
 * @returns The declaration with its hash and the pinned article node.
 * @example const prepared = await prepareSwiftTestStudy(configuration, books, control)
 */
export function prepareSwiftTestStudy(
  configuration: SwiftTestConfiguration,
  books: RepositoryBookStore,
  control: StudyPreparationControl,
  now = Date.now,
) {
  return prepareNodeServerStudy(
    configuration,
    books,
    control,
    now,
    'Swift test',
    SWIFT_TEST_PROFILE,
  )
}
