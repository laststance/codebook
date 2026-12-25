import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { FakeRustTestRuntime } from './utils/fakeRustTestRuntime'
import {
  createRustTestHarness,
  startFakeRustTestRun,
} from './utils/rustTestHarness'

/** The sentence codebook_explain and codebook_reveal refuse a Rust test stop with. */
const RUST_STOP_EXPLAINED_IN_CHAT =
  'Rust test stops are explained in the chat: read rustTest.pause in the run resource (path, line, source hash and the captured facts) and the native debugger, then continue with rustTest.continueArguments. codebook_explain and codebook_reveal take only a repository-browser snapshot, and a Rust test explanation is saved after the run ends through codebook_explain_node_history (codebook://help/rust-test, section save).'

// protects=a Rust test stop is explained in the chat, so codebook_explain and codebook_reveal refuse it with EVIDENCE_UNAVAILABLE and the sentence that sends the chat to rustTest.pause and to codebook_explain_node_history for the saved explanation; fails_when=the rust-test entry of SNAPSHOTLESS_PROFILE_REFUSALS is lost and both tools answer INVALID_REFERENCE "Snapshot is absent, uncommitted, or belongs to another run."; no_claim=the native debugger showing the stop
test('codebook_explain and codebook_reveal refuse a paused Rust test stop and send the chat to rustTest.pause', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)
  const identity = { instanceId: service.instanceId, runId: record.id }
  const snapshotUri = service.uri(record.id, 'snapshots/rust-1')

  // Act
  const explained = await Promise.resolve()
    .then(() =>
      service.explain({
        ...identity,
        key: 'explain',
        snapshotUri,
        sourceHash: 'a'.repeat(64),
        valuePaths: ['distance'],
        interpretation: 'The distance is the length of the input.',
      }),
    )
    .catch((error: unknown) => error)
  const revealed = await service
    .reveal({ ...identity, snapshotUri })
    .catch((error: unknown) => error)

  // Assert
  assert.ok(explained instanceof StudyError)
  assert.equal(explained.code, 'EVIDENCE_UNAVAILABLE')
  assert.equal(explained.message, RUST_STOP_EXPLAINED_IN_CHAT)
  assert.ok(revealed instanceof StudyError)
  assert.equal(revealed.code, 'EVIDENCE_UNAVAILABLE')
  assert.equal(revealed.message, RUST_STOP_EXPLAINED_IN_CHAT)
})

// protects=a Rust test run has no application images, so its images resource is refused with EVIDENCE_UNAVAILABLE and a sentence that names what the run resource holds instead; fails_when=the rust-test images refusal is lost and the read falls through to the browser capture lookup; no_claim=the run resource's own fields
test('the images resource of a Rust test run is refused and names the run resource instead', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)

  // Act
  const refusal = await readResource(
    service,
    service.uri(record.id, 'images/before'),
  ).catch((error: unknown) => error)

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'EVIDENCE_UNAVAILABLE')
  assert.equal(
    refusal.message,
    'Rust test runs have no application images: read the run resource for the stops, the verdict and the output.',
  )
})

// protects=a Rust test start whose additional stop lies outside the lines its anchor cites is refused before Cargo or the debugger starts, with a sentence that names the run's own profile (rust-test preparation refused) and the lines to send; fails_when=the refusal opens with "node-test preparation refused" for a Rust test run, or the run is created anyway; no_claim=the Node runs' refusal wording (describeCitedStopMismatch and prepareNodeTestStudy tests)
test('a Rust test start whose stop lies outside its cited lines is refused as a rust-test preparation', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { configuration } = harness
  // Revision 2 of the article cites only closest_match (lines 1 to 4), so the stop on line 10 lies outside it.
  await harness.service.repository!.publish({
    bookId: 'crate',
    expectedRevision: 1,
    key: 'narrow',
    document: {
      title: 'Crate',
      summary: 'How closest_match measures a typo.',
      nodes: [
        {
          id: 'closest-match',
          title: 'Closest match',
          sections: [
            { title: 'Closest match', text: 'Source-derived explanation.' },
          ],
          anchors: [
            {
              path: 'src/lib.rs',
              hash: configuration.testHash,
              startLine: 1,
              endLine: 4,
            },
          ],
          observations: [],
        },
      ],
      edges: [],
    },
  })

  // Act
  const { service, record, run } = await startFakeRustTestRun({
    service: harness.service,
    configuration: {
      ...configuration,
      book: { ...configuration.book, revision: 2 },
    },
  })
  const resource = await readResource(service, service.uri(record.id))
  const state = JSON.parse('text' in resource ? resource.text : '{}')

  // Assert
  assert.equal(state.error.code, 'INVALID_CONFIGURATION')
  assert.equal(
    state.error.message,
    'rust-test preparation refused: additionalStops[0] sends line 10, but anchorIndex 0 cites src/lib.rs lines 1 to 4 only. Send a line from 1 to 4. Cause: Configured position differs from its selected citation.',
  )
  assert.deepEqual(run.calls, [])
})

// protects=the run-deadline error of a Rust test says Codebook is ending the test and its debugger, not that they were stopped, and sends the chat to cleanupError (end what it names, then stop again) before a new start, because a stop whose cleanup is unconfirmed keeps the run's resources and a new start then answers BUSY; fails_when=the error claims the test and the debugger were stopped and tells the chat to start one new run while cleanupError reads cleanup-unconfirmed; no_claim=the real debugger's teardown (ownedRustTestRun and vscodeRustLldbDebugger tests)
test('a Rust test whose cleanup is unconfirmed at the run deadline is not reported as stopped', async (context) => {
  // Arrange
  let nowMs = 1_000_000
  const harness = await createRustTestHarness({ now: () => nowMs })
  const run = new FakeRustTestRuntime()
  // The shutdown's own stop is confirmed, as after the learner ended what was left.
  context.after(async () => {
    run.stopFailure = undefined
    await harness.close()
  })
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.pauseAt(0)
  run.stopFailure = new StudyError(
    'RUST_TEST_FAILED',
    'Codebook could not confirm that every process of the Rust test run ended: lldb-dap (process group 4100) may still be running. End the processes this message names, then stop the run again.',
    undefined,
    undefined,
    undefined,
    {
      reason: 'cleanup-unconfirmed',
      remainingProcesses: [
        'lldb-dap (process group 4100) may still be running',
      ],
    },
  )

  // Act
  nowMs = record.deadlineAt + 1
  service.maintain()
  await waitUntil(
    () => record.cleanupError !== undefined,
    'the release of the run past its deadline failed',
  )
  const resource = await readResource(service, service.uri(record.id))
  const state = JSON.parse('text' in resource ? resource.text : '{}')

  // Assert
  assert.equal(state.error.code, 'RUST_TEST_FAILED')
  assert.deepEqual(state.error.details, { reason: 'run-deadline' })
  assert.equal(
    state.error.message,
    'The Rust test run reached its whole-run limit of 30 minutes before the test exited, so Codebook is ending the test and its debugger. Read the run resource: when cleanupError names something that may still be running, end it and stop the run again; otherwise the run is released and one new run can start, and rustTest.cleanupUnconfirmable, when present, names a process Codebook could not check, for the learner to look for.',
  )
  assert.equal(state.cleanupError.code, 'RUST_TEST_FAILED')
  assert.equal(state.cleanupError.details.reason, 'cleanup-unconfirmed')
  assert.equal(record.stopped, false)
})
