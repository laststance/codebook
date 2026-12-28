import type { BundleSource } from '../repositoryBundle'

import { selectEvaluatedModule } from './extractDevelopmentModule'
import { nextModuleAddressesOf } from './nextModuleAddressesOf'

/**
 * Picks a module of a webpack layer out of a chunk's decoded modules, under the address the installed Next version writes.
 * Called by the Pages Router's readers ({@link readPagesDevelopmentBundle}, {@link readPagesServerBundle}, {@link readNextServerOnlyReason}, {@link sealLibraryStop}), whose layers have no name before Next 15.2.
 * @param moduleTexts - The decoded modules of one chunk.
 * @param identity - The cited original and the chunk, as {@link selectEvaluatedModule} takes them.
 * @param module - The layer by its current name, and the module as Next names it (`./pages/index.tsx`).
 * @param deadline - The `performance.now()` time after which the search stops.
 * @returns The sealed bundle, whose `scriptUrl` is the address found; `undefined` when the chunk holds the module under none of them.
 * @throws As {@link selectEvaluatedModule}.
 * @example
 * selectNextModule(texts, identity, { layer: 'pages-dir-node', modulePath: './pages/index.tsx' }, deadline)?.scriptUrl
 * // => 'webpack-internal:///./pages/index.tsx' in a build of Next 14
 */
export function selectNextModule(
  moduleTexts: readonly string[],
  identity: Parameters<typeof selectEvaluatedModule>[1],
  module: { layer: string; modulePath: string },
  deadline: number,
): BundleSource | undefined {
  for (const address of nextModuleAddressesOf(
    module.layer,
    module.modulePath,
  )) {
    const bundle = selectEvaluatedModule(
      moduleTexts,
      identity,
      address,
      deadline,
    )
    if (bundle) return bundle
  }
  return undefined
}
