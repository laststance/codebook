import { posix } from 'node:path'

import { guardWithoutPageRefusal } from '../nextRefusals'

import { afterOperationOf } from './afterOperationOf'
import type { ConfiguredStop } from './configuredStops'
import { guardNameOf } from './guardNameOf'
import type { ResolvedNextPackage } from './resolveNextPackage'

/**
 * Refuses a stop in the project's proxy or middleware that names no page, while nothing has started.
 *
 * Why it exists: this code runs for every request it matches, so only the page says which visit is meant. The seal of the entry page would refuse such a stop later, as code that the entry page does not hold.
 * Called by {@link ConfiguredBrowserRun} for a Next run before its server starts.
 * @param stops - The declared stops.
 * @param nextPackage - The application, whose folder, page extensions and version say which file is meant.
 * @throws `NEXT_STOP_NOT_SEALED` with `details.reason` `guard-without-page`.
 * @example assertGuardStopsNamePages(configuredStops(configuration), nextPackage) // throws for a stop in proxy.ts without `page`
 */
export function assertGuardStopsNamePages(
  stops: readonly ConfiguredStop[],
  nextPackage: Pick<
    ResolvedNextPackage,
    'packageRootRelative' | 'pageExtensions' | 'nextVersion' | 'sourceFolder'
  >,
): void {
  for (const [index, stop] of stops.entries()) {
    const { path, line } = stop.source
    const guard = guardNameOf(
      posix.relative(nextPackage.packageRootRelative, path),
      nextPackage,
    )
    const isNamed =
      stop.participant === 'server' &&
      'page' in stop &&
      stop.page !== undefined &&
      afterOperationOf(stop) !== 0
    if (guard && !isNamed)
      throw guardWithoutPageRefusal(`${path}:${line}`, index, guard)
  }
}
