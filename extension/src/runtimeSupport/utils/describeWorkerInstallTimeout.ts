import { MILLISECONDS_PER_SECOND } from '../../constants'

/**
 * Words the failure of an owned launch whose wait for the install of the extension's service worker ran out, naming the last status Chrome reported for each version of the worker.
 *
 * Why it exists: at that bound the launch ends instead of stopping a worker Chrome may still be installing (such a stop fails the install for good, Cycle 0155 task 2), and the chat needs the worker's last state to explain the failure.
 * Called by the owned launch ({@link launchOwnedExtensionBrowser}) when its install wait timed out. The statuses are Chrome's own words (`new`, `installing`, `installed`, `activating`, …) by version id, so the sentence holds no path.
 * @param statuses - The last status Chrome reported for each version of the extension's worker, by version id, in the order Chrome first reported each version.
 * @param boundMs - The wait's bound.
 * @returns The sentence of the launch's `RUNTIME_FAILED`:
 * - when Chrome reported versions: each version with its last status
 * - when it reported none: that it reported no version
 * @example
 * describeWorkerInstallTimeout(new Map([['0', 'installing']]), 10_000) // => 'The extension’s service worker did not finish installing within 10 s: Chrome last reported version 0 as installing.'
 * describeWorkerInstallTimeout(new Map(), 10_000) // => 'The extension’s service worker did not finish installing within 10 s: Chrome reported no version of it.'
 */
export function describeWorkerInstallTimeout(
  statuses: ReadonlyMap<string, string>,
  boundMs: number,
): string {
  // Every reported version is named, the settled ones too, so the sentence shows which one held the install.
  const lastReported =
    statuses.size === 0
      ? 'Chrome reported no version of it'
      : `Chrome last reported ${[...statuses]
          .map(([versionId, status]) => `version ${versionId} as ${status}`)
          .join(', ')}`
  return `The extension’s service worker did not finish installing within ${boundMs / MILLISECONDS_PER_SECOND} s: ${lastReported}.`
}
