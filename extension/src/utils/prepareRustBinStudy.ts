import { RUST_BIN_PROFILE } from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'

import { prepareNodeServerStudy } from './prepareNodeServerStudy'

/**
 * Computes the public `configurationHash` of a `rust-bin` declaration without hashing raw CLI `args` values (replacing them with `argCount`), so neither the public manifest nor `header.json` enables offline dictionary guessing of sensitive CLI arguments.
 *
 * @param configuration - Strictly parsed `rust-bin` declaration.
 * @returns SHA-256 hex digest over the non-argument declaration fields plus `argCount`.
 * @example publicRustBinConfigurationHash(configuration) // => 64-hex sha256 independent of raw args
 */
export function publicRustBinConfigurationHash(
  configuration: RustBinConfiguration,
): string {
  const { args, ...publicFields } = configuration
  return sha256(JSON.stringify({ ...publicFields, argCount: args.length }))
}

/**
 * Pins a `rust-bin` run's declared `.rs` stops to the retained article revision before Cargo planning, confirmation, compilation, or launch.
 * Replaces the raw configuration hash with {@link publicRustBinConfigurationHash} so public manifests and replay headers never depend on raw CLI argument values.
 * Called by `StudyService` as the first async step of `rust-bin` preparation.
 *
 * @param configuration - Strictly parsed `rust-bin` declaration.
 * @param books - Workspace retained article store.
 * @param control - Cancellation signal and preparation deadline.
 * @param now - Clock function for deadline checks.
 * @returns Declaration, its arg-independent SHA-256 hash, and pinned article descriptor.
 * @example const prepared = await prepareRustBinStudy(configuration, books, control)
 */
export async function prepareRustBinStudy(
  configuration: RustBinConfiguration,
  books: Parameters<typeof prepareNodeServerStudy>[1],
  control: Parameters<typeof prepareNodeServerStudy>[2],
  now = Date.now,
) {
  const prepared = await prepareNodeServerStudy(
    configuration,
    books,
    control,
    now,
    'Rust binary',
    RUST_BIN_PROFILE,
  )
  return {
    ...prepared,
    configurationHash: publicRustBinConfigurationHash(configuration),
  }
}
