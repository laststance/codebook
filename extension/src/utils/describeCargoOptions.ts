import type { RustCargoOptions } from '../rustCargoOptionSchemas'

/**
 * Words where Cargo ran and which features it enabled, when the declaration says so.
 * Called by {@link createRustBinRunAsker} for the confirmation and by {@link projectServerApplication} for the reopened replay, so both name a run alike.
 * @param options - The declared Cargo options.
 * @returns The clause; empty for a run in the repository root with default features.
 * @example describeCargoOptions({ cargoFolder: 'vendor/aube', allFeatures: true }) // => 'in Cargo folder vendor/aube with all features'
 */
export function describeCargoOptions({
  cargoFolder,
  features,
  allFeatures,
  noDefaultFeatures,
}: RustCargoOptions): string {
  return [
    cargoFolder ? `in Cargo folder ${cargoFolder}` : '',
    allFeatures ? 'with all features' : '',
    features ? `with features ${features.join(', ')}` : '',
    noDefaultFeatures ? 'without default features' : '',
  ]
    .filter(Boolean)
    .join(' ')
}
