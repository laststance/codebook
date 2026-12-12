import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { readResource } from '../resources'

import {
  createRustTestHarness,
  startFakeRustTestRun,
} from './utils/rustTestHarness'

/** The sentence codebook_explain and codebook_reveal refuse a Rust test stop with. */
const RUST_STOP_EXPLAINED_IN_CHAT =
  'Rust test stops are explained in the chat: read rustTest.pause in the run resource (path, line, source hash and the captured facts) and the native debugger, then continue with rustTest.continueArguments. codebook_explain and codebook_reveal take only a repository-browser snapshot, and API 1.52 saves no Rust test explanation (codebook://help/rust-test).'

// protects=a Rust test stop is explained in the chat, so codebook_explain and codebook_reveal refuse it with EVIDENCE_UNAVAILABLE and the sentence that sends the chat to rustTest.pause; fails_when=the rust-test entry of SNAPSHOTLESS_PROFILE_REFUSALS is lost and both tools answer INVALID_REFERENCE "Snapshot is absent, uncommitted, or belongs to another run."; no_claim=the native debugger showing the stop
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
