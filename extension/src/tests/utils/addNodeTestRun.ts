import { randomUUID } from 'node:crypto'

import type { workspaceHarness } from '../studyWorkspaceHarness'

import { nodeTestHistoryHeader } from './nodeTestHistoryFixture'

type Service = Awaited<ReturnType<typeof workspaceHarness>>['service']
type Run = Parameters<Service['state']>[0]

/**
 * Gives a window a `node-test` run in a chosen phase without starting a test, for tests of what the reader shows of a run without a page.
 * @param service - The window's service.
 * @param nodePhase - Where the run stands.
 * @param id - The run's id; the study it saves is `<instance>_<id>`.
 * @returns The run; a test moves it on by setting `nodePhase` or `stopped`.
 * @example const run = addNodeTestRun(harness.service, 'paused'); run.nodePhase = 'completed'
 */
export function addNodeTestRun(
  service: Service,
  nodePhase: Run['nodePhase'],
  id: string = randomUUID(),
): Run {
  const run: Run = {
    id,
    profile: 'node-test',
    key: 'run',
    instanceId: service.instanceId,
    configuration: nodeTestHistoryHeader(service.nodeHistoryStore!.workspaceKey)
      .configuration,
    signature: 'sig',
    createdAt: 1,
    // An hour ahead: the service's own maintenance turn stops a run whose deadline has passed, also in the middle of a slow test.
    deadlineAt: Date.now() + 3_600_000,
    cancellation: new AbortController(),
    prepared: true,
    preparation: Promise.resolve(),
    stopping: false,
    stopped: false,
    nodePhase,
    nodeHistoryStatus: 'complete',
    actions: new Map(),
    explanations: new Map(),
    explanationKeys: new Map(),
    sourceReveals: new Set(),
    placeGuards: new Map(),
  }
  service.records.set(id, run)
  return run
}
