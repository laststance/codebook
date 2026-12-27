import { RUST_TEST_PROFILE } from '../constants'
import type { RepositoryBookStore } from '../repositoryBook'
import type { RustTestConfiguration } from '../rustTestConfigSchemas'

import {
  prepareNodeServerStudy,
  type StudyPreparationControl,
} from './prepareNodeServerStudy'

/**
 * Pins a `rust-test` run's declared `.rs` stops to the exact retained article revision before Cargo compiles or `codebook-lldb` launches anything, so a stop whose citation or file changed is refused with zero side effects.
 *
 * Why it exists: shares `prepareNodeServerStudy`'s immutable book-node pinning while naming the run `Rust test` in refusals, and `rust-test` in the opening of a cited-stop refusal (`rust-test preparation refused: …`).
 * Called by `StudyService` as the first asynchronous step of `rust-test` preparation.
 *
 * @param configuration - The strictly parsed `rust-test` configuration.
 * @param books - The workspace's retained articles.
 * @param control - Shared cancellation and preparation deadline.
 * @param now - Clock used to check the preparation deadline.
 * @returns The configuration, its SHA-256 hash, and the retained article descriptor.
 * @throws What `prepareNodeServerStudy` throws.
 *
 * @example
 * ```ts
 * const { descriptor } = await prepareRustTestStudy(configuration, books, { signal, deadlineAt })
 * ```
 */
export function prepareRustTestStudy(
  configuration: RustTestConfiguration,
  books: RepositoryBookStore,
  control: StudyPreparationControl,
  now = Date.now,
) {
  return prepareNodeServerStudy(
    configuration,
    books,
    control,
    now,
    'Rust test',
    RUST_TEST_PROFILE,
  )
}
