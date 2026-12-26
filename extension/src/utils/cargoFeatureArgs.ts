import type { CargoFeatureSelection } from '../rustCargoOptionSchemas'

/**
 * The Cargo flags of the declared features, and the package's own manifest beside them.
 *
 * Why the manifest: with `resolver = "1"` (every 2018 workspace that names no other) Cargo applies `--features` to the package of the manifest it was started on alone, and silently ignores them for a package chosen with `--package`. Cargo still runs in its own folder, which decides its configuration.
 * Called by {@link cargoTestSelectionArgs} and {@link cargoBinSelectionArgs}, so the build and the environment capture enable the same features.
 *
 * @param plan - The package's `Cargo.toml` as Cargo names it, and the features {@link pickCargoFeatures} kept.
 * @returns The arguments; none without declared features, so such a command stays as it was.
 * @example cargoFeatureArgs({ manifestPath: '/repo/crates/core/Cargo.toml', cargoFeatures: { features: ['runtime', 'viz'] } })
 * // => ['--manifest-path', '/repo/crates/core/Cargo.toml', '--features', 'runtime,viz']
 */
export function cargoFeatureArgs(plan: {
  manifestPath: string
  cargoFeatures: CargoFeatureSelection
}): string[] {
  const { cargoFeatures } = plan
  if (Object.keys(cargoFeatures).length === 0) return []
  return [
    '--manifest-path',
    plan.manifestPath,
    ...(cargoFeatures.allFeatures ? ['--all-features'] : []),
    ...(cargoFeatures.noDefaultFeatures ? ['--no-default-features'] : []),
    ...(cargoFeatures.features
      ? ['--features', cargoFeatures.features.join(',')]
      : []),
  ]
}
