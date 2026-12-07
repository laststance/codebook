import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { assertStudyCheckpoint } from '../utils/assertStudyCheckpoint'
import { captureStudy } from '../utils/captureStudy'
import type { PageRequestsFact } from '../utils/pageRequestsFact'

import {
  commitNextStop,
  configuredServiceHarness,
} from './utils/configuredServiceHarness'
import { ControlledOperationsRuntime } from './utils/controlledOperationsRuntime'

/** A fact the saved schema accepts: the page's fetch after operation 1, still waiting. */
const SAVABLE_FACT: PageRequestsFact = {
  available: true,
  sinceOperation: 1,
  requests: [
    {
      method: 'GET',
      path: '/dashboard/invoices',
      type: 'fetch',
      sentAfterMs: 12,
      state: 'unanswered',
    },
  ],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET /dashboard/invoices (12 ms after the input, no answer yet).",
}

/** A fact the saved schema refuses: its path lost the leading "/" to a mask, as the log kept it before Cycle 0167's fix. */
const UNSAVABLE_FACT: PageRequestsFact = {
  ...SAVABLE_FACT,
  requests: [{ ...SAVABLE_FACT.requests[0]!, path: '[masked]/invoices' }],
  sentence:
    "Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET [masked]/invoices (12 ms after the input, no answer yet).",
}

/**
 * Runs a browser-only version 3 run with two browser stops after its click through the service until both pauses are committed, each carrying its fact of `facts` as `pageRequests`.
 * @param context - The running test, which owns the harness cleanup.
 * @param facts - The fact of each pause, in order.
 * @returns The service, the run's record, its runtime and the library key a capture is taken with.
 * @example const { service, record } = await runWithTwoPauses(context, [UNSAVABLE_FACT, SAVABLE_FACT])
 */
async function runWithTwoPauses(
  context: TestContext,
  facts: [PageRequestsFact, PageRequestsFact],
) {
  const harness = await configuredServiceHarness(
    context,
    undefined,
    (directory, definition) =>
      new ControlledOperationsRuntime(directory, definition),
  )
  const { service, configuration } = harness
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'one',
    configuration: {
      version: 3,
      adapter: configuration.adapter,
      book: configuration.book,
      source: configuration.source,
      participant: 'browser',
      afterOperation: 1,
      before: configuration.action.before,
      after: configuration.action.after,
      operations: [
        { kind: 'click', title: 'Create Invoice', selector: '#submit' },
      ],
      inspections: configuration.inspections,
      // A second browser stop at the same place, so the run's two pauses are two observations of the study.
      additionalStops: [
        {
          participant: 'browser',
          source: configuration.source,
          anchorIndex: configuration.book.anchorIndex,
          inspections: configuration.inspections,
          afterOperation: 1,
        },
      ],
    },
  })
  const record = service.record(receipt)
  await record.preparation
  const runtime = harness.runtimes[0]
  assert.ok(runtime instanceof ControlledOperationsRuntime)
  runtime.pausesOnAction = true
  // The real run journals the dispatch receipt of an operation before its stop commits; the saved time comes from it.
  runtime.evidence.record('input.dispatched', { operationIndex: 1 })
  await service.performAction({
    ...receipt,
    key: 'op-1',
    action: 'repository-operation',
  })
  commitNextStop(runtime)
  runtime.snapshots[0]!.pageRequests = facts[0]
  runtime.snapshots[1]!.pageRequests = facts[1]
  return {
    service,
    record,
    runtime,
    workspaceKey: harness.library.workspaceKey,
  }
}

// Value: protects=a learner never loses the saved replay of a run because of one pause's page request fact: a fact the saved schema refuses is left out of that observation (the replay then says page requests were not recorded there), the other pauses keep theirs, the study still saves as format 26, a second checkpoint gives the same observations so the library accepts it, and the run's journal says once which pause's fact was left out; fails_when=captureStudy parses the fact with the observation and throws, so every checkpoint of the run fails with "History not saved" (Cycle 0167 review), or it drops the other pauses' facts, or two checkpoints disagree, or the journal stays silent or repeats the event at each checkpoint; why_new=captureStudy kept every fact and parsed it strictly; seam=the test sets each pause's fact on the controlled runtime's snapshots; no_claim=which facts a real run produces (pageRequestLog.test.ts and pageRequestsService.test.ts)
test('a pause fact the saved schema refuses is left out of its observation, and the study still saves with the other pause’s fact', async (context) => {
  // Arrange
  const { service, record, runtime, workspaceKey } = await runWithTwoPauses(
    context,
    [UNSAVABLE_FACT, SAVABLE_FACT],
  )
  // Act
  const first = await captureStudy(service, record, workspaceKey)
  const second = await captureStudy(service, record, workspaceKey)
  // Assert
  assert.ok(first && second)
  assert.equal(first.version, 26)
  assert.deepEqual(
    first.observations.map((observation) => 'pageRequests' in observation),
    [false, true],
  )
  assert.deepEqual(first.observations[1]!.pageRequests, SAVABLE_FACT)
  assert.equal(
    JSON.stringify(second.observations),
    JSON.stringify(first.observations),
  )
  assert.doesNotThrow(() => assertStudyCheckpoint(first, second))
  assert.deepEqual(
    runtime.evidence.events
      .filter((event) => event.type === 'page.requests-withheld')
      .map((event) => event.detail),
    [{ snapshotId: 'browser-session:1', field: 'requests.0.path' }],
  )
})
