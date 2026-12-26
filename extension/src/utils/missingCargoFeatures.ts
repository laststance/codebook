import type { CargoFeatureSelection } from '../rustCargoOptionSchemas'

/** What `cargo metadata` says about a package's features. */
export type CargoFeatureTable = {
  name: string
  features?: Readonly<Record<string, readonly string[]>>
  dependencies?: ReadonlyArray<{ kind?: string | null; path?: string | null }>
}

/** What a dependency's feature begins with: `serde` in `serde/std` and in `serde?/std`. */
const DEPENDENCY_PART = /^[^/?]+/

/**
 * Lists the features a target requires that are certainly off, from the package's own `[features]` table.
 *
 * Why it exists: Cargo says the same, but only when it builds, after the learner has agreed to a run that cannot start.
 * What the table cannot decide counts as on and stays Cargo's question: a feature of a dependency (`serde/std`), the optional dependency such an entry turns on, and everything in a package with a dev-dependency by path, which can lead back to it and turn its features on.
 * Called by {@link planRustBinExecution} once the program is selected.
 *
 * @param pkg - The package, as `cargo metadata` gives it.
 * @param required - The target's `required-features`.
 * @param selection - The declared features.
 * @returns The missing ones in the target's order; empty when nothing is certainly missing.
 * @example missingCargoFeatures({ name: 'cli', features: { default: ['a'], a: [], b: [] } }, ['a', 'b'], {}) // => ['b']
 */
export function missingCargoFeatures(
  { name: packageName, features = {}, dependencies = [] }: CargoFeatureTable,
  required: readonly string[],
  selection: CargoFeatureSelection,
): string[] {
  const canLeadBack = dependencies.some(
    ({ kind, path }) => kind === 'dev' && path,
  )
  if (selection.allFeatures || canLeadBack) return []
  const table = new Map(Object.entries(features))
  // Cargo takes `cli/viz` for the feature `viz` of the package `cli` itself.
  const ownPrefix = `${packageName}/`
  const entries = [
    ...(selection.features ?? []).map((name) =>
      name.startsWith(ownPrefix) ? name.slice(ownPrefix.length) : name,
    ),
    ...(selection.noDefaultFeatures ? [] : ['default']),
  ]
  const enabled = new Set<string>()
  // The list grows while it is read: a feature turns on others.
  for (const entry of entries) {
    if (enabled.has(entry)) continue
    enabled.add(entry)
    entries.push(
      ...(DEPENDENCY_PART.exec(entry) ?? []),
      ...(table.get(entry) ?? []),
    )
  }
  return required.filter((name) => !name.includes('/') && !enabled.has(name))
}
