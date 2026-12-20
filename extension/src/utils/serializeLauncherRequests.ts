import type { DevelopmentApp } from '../developmentServerAdapter'
import type {
  ViteLauncherCommand,
  ViteLauncherReport,
} from '../viteLauncherProtocol'

import { nextLauncherMessageBefore } from './nextLauncherMessageBefore'
import { parseViteLauncherReport } from './parseViteLauncherReport'

/** The tail of each launcher's request chain; a settled tail means the launcher is free. */
const requestChains = new WeakMap<object, Promise<unknown>>()

/** Monotonic request identifier shared by serialized Vite launcher request/response commands. */
let lastSerializedRequestId = 0

/**
 * Runs one launcher request only after every earlier request on the same launcher process has finished.
 *
 * Why it exists: the launcher answers over one shared message queue (`nextMessage` shifts a report off for good), so two requests waiting at once can steal each other's answers and the loser times out. Called by {@link requestViteLibraryModules}, {@link requestViteModuleTransformEvidence}, and {@link awaitViteOptimizerIdle} around their send-and-wait.
 *
 * A failed or timed-out earlier request does not block later ones. A late answer of such a request is skipped by the next waiter, which ignores reports that are not its own.
 *
 * @param app - The started launcher process; requests are ordered per process.
 * @param request - Sends one command and waits for its answer.
 * @returns What the request returned.
 * @throws What the request throws (its own failure only).
 * @example
 * const modules = await serializeLauncherRequests(app, () => sendAndWait())
 */
export async function serializeLauncherRequests<T>(
  app: object,
  request: () => Promise<T>,
): Promise<T> {
  const previous = requestChains.get(app) ?? Promise.resolve()
  // Wait for the previous request whatever its outcome, then run this one.
  const current = previous.then(
    () => request(),
    () => request(),
  )
  requestChains.set(app, current)
  return current
}

/**
 * Sends one request-id-keyed command over a serialized Vite launcher IPC channel and returns the first report that `extract` matches before `timeoutMs`.
 *
 * Why it exists: eliminates duplicated send/parse/deadline loops across {@link requestViteLibraryModules} and {@link requestViteModuleTransformEvidence}.
 *
 * @param app - Started Vite launcher process.
 * @param buildCommand - Builds the IPC command for the allocated `requestId`.
 * @param extract - Extracts the typed answer when `report` matches `requestId`; returns `undefined` for unrelated reports.
 * @param timeoutMs - Total wait budget in milliseconds.
 * @param signal - Ends the wait when cancelled.
 * @returns The matched answer.
 */
export async function sendSerializedLauncherRequest<T>(
  app: Pick<DevelopmentApp, 'send' | 'nextMessage'>,
  buildCommand: (requestId: number) => ViteLauncherCommand,
  extract: (report: ViteLauncherReport, requestId: number) => T | undefined,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted()
  return serializeLauncherRequests(app, async () => {
    signal.throwIfAborted()
    lastSerializedRequestId += 1
    const requestId = lastSerializedRequestId
    app.send(buildCommand(requestId))
    // Reports that belong to no pending request (a late optimizer answer, a timed-out request's answer) are skipped without restarting the deadline.
    const deadlineAtMs = performance.now() + timeoutMs
    for (;;) {
      const report = parseViteLauncherReport(
        await nextLauncherMessageBefore(app, deadlineAtMs, signal),
      )
      const matched = extract(report, requestId)
      if (matched !== undefined) return matched
    }
  })
}
