/**
 * Reads a string field of a CDP answer.
 * Called by the owned launch for ids the browser returns (extension id, target id, session id).
 * @param result - The answer's `result` object.
 * @param field - The field name.
 * @returns The string.
 * @throws When the field is absent or not a string.
 * @example
 * readCdpString({ id: 'abc' }, 'id') // => 'abc'
 */
export function readCdpString(
  result: Record<string, unknown>,
  field: string,
): string {
  const value = result[field]
  if (typeof value !== 'string')
    throw new Error(`CDP answer has no string "${field}"`)
  return value
}

/** One entry of `Target.getTargets`, reduced to what the owned launch reads. */
export type CdpTargetInfo = {
  targetId: string
  type: string
  url: string
  /** Set for the tab in front of its window, where Chrome says so. */
  isInFront?: true
}

/**
 * Reads the target list of a `Target.getTargets` answer.
 * Called by the owned launch's polls for the initial tab, the service workers of the extension and the surface.
 * @param result - The answer's `result` object.
 * @returns Every entry that has a target id, a type and a url; others are skipped.
 * @example
 * readCdpTargets({ targetInfos: [{ targetId: 'T1', type: 'page', url: 'about:blank' }] }) // => [{ targetId: 'T1', type: 'page', url: 'about:blank' }]
 */
export function readCdpTargets(
  result: Record<string, unknown>,
): CdpTargetInfo[] {
  const infos = result.targetInfos
  if (!Array.isArray(infos)) return []
  const targets: CdpTargetInfo[] = []
  for (const info of infos) {
    if (typeof info !== 'object' || info === null) continue
    const { targetId, type, url, embedderData } = info
    if (
      typeof targetId === 'string' &&
      typeof type === 'string' &&
      typeof url === 'string'
    )
      targets.push({
        targetId,
        type,
        url,
        ...(embedderData?.tabActive === true && { isInFront: true }),
      })
  }
  return targets
}

/** One version of a `ServiceWorker.workerVersionUpdated` event, reduced to what the owned launch reads; `status` is Chrome's (`new`, `installing`, `installed`, `activating`, `activated` or `redundant`). */
type CdpWorkerVersion = {
  versionId: string
  scriptURL: string
  status: string
}

/**
 * Reads the versions of a `ServiceWorker.workerVersionUpdated` event.
 * Called by the owned launch's watch of the extension's service worker while Chrome installs it.
 * @param params - The event's `params` object.
 * @returns Every version that has a version id, a script URL and a status; a partial or malformed entry is skipped.
 * @example
 * readCdpWorkerVersions({ versions: [{ versionId: '0', registrationId: '0', scriptURL: 'chrome-extension://abc/worker.js', status: 'installing', runningStatus: 'running' }] }) // => [{ versionId: '0', scriptURL: 'chrome-extension://abc/worker.js', status: 'installing' }]
 */
export function readCdpWorkerVersions(
  params: Record<string, unknown>,
): CdpWorkerVersion[] {
  const reported = params.versions
  if (!Array.isArray(reported)) return []
  const versions: CdpWorkerVersion[] = []
  for (const entry of reported) {
    if (typeof entry !== 'object' || entry === null) continue
    const { versionId, scriptURL, status } = entry
    if (
      typeof versionId === 'string' &&
      typeof scriptURL === 'string' &&
      typeof status === 'string'
    )
      versions.push({ versionId, scriptURL, status })
  }
  return versions
}
