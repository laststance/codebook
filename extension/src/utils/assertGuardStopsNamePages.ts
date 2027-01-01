import { posix } from 'node:path'

import { guardWithoutPageRefusal } from '../nextRefusals'

import { afterOperationOf } from './afterOperationOf'
import type { ConfiguredStop } from './configuredStops'
import { guardNameOf } from './guardNameOf'
import type { ResolvedNextPackage } from './resolveNextPackage'

/**
 * Refuses a stop in the project's proxy or middleware that does not say which visit it is for, while nothing has started.
 *
 * Why it exists: this code runs for every request it matches, so only the page says which visit is meant; at the load of the first page `runsIn` says that it is that one. A run on webpack seals the stops of the first page from the page's own code, which does not hold this file.
 * Called by {@link ConfiguredBrowserRun} for a Next run before its server starts.
 * @param stops - The declared stops.
 * @param nextPackage - The application, whose folder, page extensions and version say which file is meant.
 * @param bundler - The bundler that the run starts Next with.
 * @throws `NEXT_STOP_NOT_SEALED` with `details.reason` `guard-without-page`.
 * @example assertGuardStopsNamePages(configuredStops(configuration), nextPackage, 'webpack') // throws for a stop in proxy.ts without `page`
 */
export function assertGuardStopsNamePages(
  stops: readonly ConfiguredStop[],
  nextPackage: Pick<
    ResolvedNextPackage,
    'packageRootRelative' | 'pageExtensions' | 'nextVersion' | 'sourceFolder'
  >,
  bundler: 'webpack' | 'turbopack',
): void {
  for (const [index, stop] of stops.entries()) {
    const { path, line } = stop.source
    const isDeclared = 'runsIn' in stop && stop.runsIn !== undefined
    const guard = guardNameOf(
      posix.relative(nextPackage.packageRootRelative, path),
      nextPackage,
    )
    const isAtEntry = afterOperationOf(stop) === 0
    const isNamed = isAtEntry
      ? isDeclared && bundler === 'turbopack'
      : 'page' in stop && stop.page !== undefined
    if ((guard || isDeclared) && !(isNamed && stop.participant === 'server'))
      throw guardWithoutPageRefusal(`${path}:${line}`, index, {
        guard: guard ?? 'proxy or middleware',
        bundler,
      })
  }
}
