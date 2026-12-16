import { RUST_BIN_PROFILE } from '../constants'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'

import { prepareNodeServerStudy } from './prepareNodeServerStudy'

/**
 * Pins a `rust-bin` run's declared `.rs` stops to the retained article revision before Cargo planning, confirmation, compilation, or launch.
 * Called by `StudyService` as the first async step of `rust-bin` preparation.
 *
 * @param configuration - Strictly parsed `rust-bin` declaration.
 * @param books - Workspace retained article store.
 * @param control - Cancellation signal and preparation deadline.
 * @param now - Clock function for deadline checks.
 * @returns Declaration, its SHA-256 hash, and pinned article descriptor.
 * @example const prepared = await prepareRustBinStudy(configuration, books, control)
 */
export function prepareRustBinStudy(
  configuration: RustBinConfiguration,
  books: Parameters<typeof prepareNodeServerStudy>[1],
  control: Parameters<typeof prepareNodeServerStudy>[2],
  now = Date.now,
) {
  return prepareNodeServerStudy(
    configuration,
    books,
    control,
    now,
    'Rust binary',
    RUST_BIN_PROFILE,
  )
}
