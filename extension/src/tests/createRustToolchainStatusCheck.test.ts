import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RustToolchainStatus } from '../rustTestRuntimeTypes'
import { createRustToolchainStatusCheck } from '../utils/createRustToolchainStatusCheck'

import { defer } from './utils/defer'

/** What the passive probe of a ready machine answers. */
const READY_TOOLCHAIN: RustToolchainStatus = {
  ready: true,
  missing: [],
  cargoVersion: 'cargo 1.100.0',
  hasCargoManifest: true,
  executables: { cargo: '/opt/cargo/bin/cargo' },
}

// protects=frequent codebook_status polls reuse one probe answer for the reuse time and probe again after it, so the four programs never run on every call; fails_when=each call probes, or the answer is kept past its reuse time; no_claim=the probe's own programs
test('the Rust toolchain check probes once within the reuse time and again after it', async () => {
  // Arrange
  let nowMs = 0
  let probes = 0
  const check = createRustToolchainStatusCheck({
    probe: async () => {
      probes += 1
      return READY_TOOLCHAIN
    },
    now: () => nowMs,
    reuseMs: 10_000,
  })

  // Act
  await check()
  nowMs = 9_999
  await check()
  const probesWithinReuse = probes
  nowMs = 10_000
  await check()

  // Assert
  assert.equal(probesWithinReuse, 1)
  assert.equal(probes, 2)
})

// protects=calls made while a probe runs wait for it instead of starting another, however long it takes; fails_when=a second probe starts beside the running one; no_claim=none beyond protects
test('the Rust toolchain check lets calls during a running probe wait for it', async () => {
  // Arrange
  let probes = 0
  const answer = defer<RustToolchainStatus>()
  const check = createRustToolchainStatusCheck({
    probe: () => {
      probes += 1
      return answer.promise
    },
    now: () => 0,
  })

  // Act
  const first = check()
  const second = check()
  answer.resolve(READY_TOOLCHAIN)
  const answers = await Promise.all([first, second])

  // Assert
  assert.equal(probes, 1)
  assert.deepEqual(answers, [READY_TOOLCHAIN, READY_TOOLCHAIN])
})

// protects=a probe that throws reads as a toolchain that is not ready with a sentence naming the cause and the next step, and never rejects the status call; fails_when=the call rejects or reads ready; no_claim=the probe's own failures
test('a Rust toolchain probe that throws reads not ready and never rejects', async () => {
  // Arrange
  const check = createRustToolchainStatusCheck({
    probe: async () => {
      throw new Error('EMFILE: too many open files')
    },
    now: () => 0,
  })

  // Act
  const status = await check()

  // Assert
  assert.equal(status.ready, false)
  assert.deepEqual(status.missing, [
    'Codebook could not check the Rust toolchain (EMFILE: too many open files); nothing was run. Call codebook_status again.',
  ])
  assert.deepEqual(status.executables, {})
})
