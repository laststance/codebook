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

// protects=a probe that throws reads as a toolchain that is not ready with a sentence naming the system error and the next step, states no root Cargo.toml fact it never read, and never rejects the status call; fails_when=the call rejects, reads ready, or claims hasCargoManifest false; no_claim=the probe's own failures, and an error message with a path (rustPlannerAndProbes3.test.ts)
test('a Rust toolchain probe that throws reads not ready, states no manifest fact and never rejects', async () => {
  // Arrange
  const check = createRustToolchainStatusCheck({
    probe: async () => {
      throw Object.assign(new Error('EMFILE: too many open files'), {
        code: 'EMFILE',
      })
    },
    now: () => 0,
  })

  // Act
  const status = await check()

  // Assert
  assert.equal(status.ready, false)
  assert.deepEqual(status.missing, [
    'Codebook could not check the Rust toolchain (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode) because of system error EMFILE; nothing was run. Call codebook_status again.',
  ])
  assert.deepEqual(status.executables, {})
  assert.equal('hasCargoManifest' in status, false)
})

// protects=a probe that threw answers only the calls that waited for it: the next codebook_status call probes again at once instead of repeating the failure for the reuse time; fails_when=the failed answer is reused within the reuse time; no_claim=the reuse of an answer that succeeded (the first test)
test('a Rust toolchain probe that threw is probed again at the next call', async () => {
  // Arrange
  let probes = 0
  const check = createRustToolchainStatusCheck({
    probe: async () => {
      probes += 1
      if (probes === 1) throw new Error('EMFILE: too many open files')
      return READY_TOOLCHAIN
    },
    now: () => 0,
    reuseMs: 10_000,
  })

  // Act
  const failed = await check()
  const next = await check()

  // Assert
  assert.equal(failed.ready, false)
  assert.equal(probes, 2)
  assert.deepEqual(next, READY_TOOLCHAIN)
})
