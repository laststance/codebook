import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { assertStudyCheckpoint } from '../utils/assertStudyCheckpoint'
import { captureStudy } from '../utils/captureStudy'
import type { PageRequestsFact } from '../utils/pageRequestsFact'
import { pageRequestsNoteOf } from '../utils/projectPauseNames'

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

// Value: protects=a study none of whose pause facts the saved schema accepts keeps the format the run takes without them (format 7 for this browser-only run), so its replay shows no page-request line at any moment, as the README and the savedPageRequestsOf docstring say; fails_when=the study is saved as format 26 although no observation holds the fact, or its replay says page requests were not recorded at a moment of it; why_new=Cycle 0167 ship review (specialist-batched docs): the docs promised the not-recorded line also for such a study, and the existing test covers only a study in which another pause kept its fact; seam=the test sets each pause's fact on the controlled runtime's snapshots; no_claim=the Study pane's paint (the Study pane tests own that); unchanged behavior, shown red with a mutant of pageRequestsNoteOf
test('a study whose every pause fact was left out keeps its older format and its replay shows no page-request line', async (context) => {
  // Arrange
  const { service, record, workspaceKey } = await runWithTwoPauses(context, [
    UNSAVABLE_FACT,
    UNSAVABLE_FACT,
  ])
  // Act
  const study = await captureStudy(service, record, workspaceKey)
  // Assert
  assert.ok(study)
  assert.equal(study.version, 7)
  assert.deepEqual(
    study.observations.map((observation) =>
      pageRequestsNoteOf(observation, study.version),
    ),
    [{}, {}],
  )
})

// Value: protects=a run's journal says once which pause's fact was left out of the saved study, also when a learner secret appears in the pause's id: the journal masks the id it keeps, so the told-once check cannot read it back; fails_when=every checkpoint journals page.requests-withheld again for the same pause; why_new=Cycle 0167 ship review (adversarial-native): the check compared the snapshotId of the journal, which a one-digit secret had masked to browser-session:[masked]; seam=the test sets a one-character learner secret on the run's evidence after the pauses are committed; no_claim=a real ask-learner operation (the evidence's own masking test covers how a secret reaches the journal)
test('a left-out pause fact is journaled once although a learner secret masks the pause id in the journal', async (context) => {
  // Arrange
  const { service, record, runtime, workspaceKey } = await runWithTwoPauses(
    context,
    [UNSAVABLE_FACT, SAVABLE_FACT],
  )
  runtime.evidence.learnerSecrets = () => new Set(['1'])
  // Act
  await captureStudy(service, record, workspaceKey)
  await captureStudy(service, record, workspaceKey)
  // Assert
  assert.deepEqual(
    runtime.evidence.events
      .filter((event) => event.type === 'page.requests-withheld')
      .map((event) => event.detail),
    [{ snapshotId: 'browser-session:[masked]', field: 'requests.0.path' }],
  )
})

// Value: protects=a save of a run whose evidence already failed leaves the run's journal and its failure as they were, so the failure that ended the run stays the last thing its journal says; fails_when=the save journals page.requests-withheld into the failed journal or changes its failure; why_new=Cycle 0167 ship review (adversarial-native): the save journaled the left-out fact whatever the evidence's state; seam=the test sets the failure on the harness's evidence, which has no bounds and so keeps an event past a failure; no_claim=bounded product evidence, which refuses an event past a failure by itself (evidence tests)
test('a save of a run whose evidence already failed journals no left-out pause fact and keeps the failure', async (context) => {
  // Arrange
  const { service, record, runtime, workspaceKey } = await runWithTwoPauses(
    context,
    [UNSAVABLE_FACT, SAVABLE_FACT],
  )
  runtime.evidence.failure = 'Error: ENOSPC: no space left on device'
  // Act
  const study = await captureStudy(service, record, workspaceKey)
  // Assert
  assert.equal(study?.version, 26)
  assert.deepEqual(
    runtime.evidence.events.filter(
      (event) => event.type === 'page.requests-withheld',
    ),
    [],
  )
  assert.equal(
    runtime.evidence.failure,
    'Error: ENOSPC: no space left on device',
  )
  // The harness's shutdown flushes the run's evidence, which refuses while it has failed; the failure is cleared once asserted.
  runtime.evidence.failure = undefined
})
