import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { requireBunTestRuntime } from '../utils/requireBunTestRuntime'
import type { RunBunProgram } from '../utils/resolveBunRuntime'

/** An error as `execFile` raises it when no such program exists. */
function missingProgram(): Error {
  return Object.assign(new Error('spawn bun ENOENT'), { code: 'ENOENT' })
}

/**
 * Awaits the lookup and returns the refusal it throws, failing the test when it resolves instead.
 * @param lookup - The lookup.
 * @returns The typed refusal.
 */
async function refusalOf(lookup: Promise<unknown>): Promise<StudyError> {
  const error = await lookup.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  assert.ok(
    error instanceof StudyError,
    `expected a refusal, got ${String(error)}`,
  )
  return error
}

// protects=AC 3's "Bun missing is refused with PREREQUISITE_MISSING naming Bun" for an adapter "bun-test" start: with no bun on the PATH and none in ~/.bun/bin the start is refused as a missing prerequisite of the test, in a sentence that names the adapter, Bun, the minimum release and where Codebook looked, with how to install it; fails_when=the start is refused with the server's NODE_SERVER_SOURCE_REFUSED or its "node-server's loader" wording, the sentence names no Bun, or the recovery tells a server run's step; no_claim=the editor's real PATH and a real Bun installation (the real-Bun tests use one)
test('a bun-test start with no Bun anywhere is refused as a missing prerequisite naming Bun', async () => {
  // Arrange
  const runProgram: RunBunProgram = async () => {
    throw missingProgram()
  }

  // Act
  const refusal = await refusalOf(
    requireBunTestRuntime(runProgram, '/Users/learner'),
  )

  // Assert
  assert.equal(refusal.code, 'PREREQUISITE_MISSING')
  assert.equal(
    refusal.message,
    'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and no bun was found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun), so nothing was launched.',
  )
  assert.equal(
    refusal.recoveryOverride,
    "Install Bun 1.4.4 or later (https://bun.sh) so that `bun` is on the editor's PATH or in ~/.bun/bin, reload the editor window, then start the test again with a new key.",
  )
})

// protects=AC 3's "Bun older than 1.4.4 is refused with PREREQUISITE_MISSING naming Bun": a bun-test start whose Bun reports 1.4.3 is refused before anything is launched, naming the release found and how to update; fails_when=an older Bun is accepted (its inspector holds tests the run cannot release), the code is another than PREREQUISITE_MISSING, or the sentence omits the release found; no_claim=SemVer pre-release ordering (resolveBunRuntime's own tests cover the shared reading)
test('a bun-test start whose Bun is older than 1.4.4 is refused as a missing prerequisite naming the release found', async () => {
  // Arrange
  const runProgram: RunBunProgram = async (program) => {
    if (program !== 'bun') throw missingProgram()
    return `${JSON.stringify({ version: '1.4.3', executable: '/opt/homebrew/bin/bun' })}\n`
  }

  // Act
  const refusal = await refusalOf(
    requireBunTestRuntime(runProgram, '/Users/learner'),
  )

  // Assert
  assert.equal(refusal.code, 'PREREQUISITE_MISSING')
  assert.equal(
    refusal.message,
    'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) is 1.4.3, so nothing was launched.',
  )
  assert.equal(
    refusal.recoveryOverride,
    'Update Bun to 1.4.4 or later (`bun upgrade`), then start the test again with a new key.',
  )
})

// protects=a bun wrapper on the PATH that prints a release longer than 64 characters cannot put it into the run manifest's bunVersion or the journal: the start is refused as an unreadable release before the history begins, without quoting it; fails_when=the over-long release is accepted and returned for the run, or the refusal quotes it; no_claim=how long real releases are (resolveBunRuntime's tests read a 64-character one)
test('a bun-test start whose Bun reports a release longer than 64 characters is refused as an unreadable release', async () => {
  // Arrange
  const runProgram: RunBunProgram = async (program) => {
    if (program !== 'bun') throw missingProgram()
    return `${JSON.stringify({ version: `1.4.5-canary.${'1'.repeat(52)}`, executable: '/opt/homebrew/bin/bun' })}\n`
  }

  // Act
  const refusal = await refusalOf(
    requireBunTestRuntime(runProgram, '/Users/learner'),
  )

  // Assert
  assert.equal(refusal.code, 'PREREQUISITE_MISSING')
  assert.equal(
    refusal.message,
    'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the release of the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) could not be read, so nothing was launched.',
  )
})

// protects=a learner whose Bun 1.4.4 or later answers gets that Bun for the bun-test run, by its real path and release; fails_when=a usable Bun is refused, or the run records the bare command instead of the binary it launches; no_claim=a real Bun installation
test('a bun-test start whose Bun answers with 1.4.5 runs on that Bun', async () => {
  // Arrange
  const runProgram: RunBunProgram = async (program) => {
    if (program !== 'bun') throw missingProgram()
    return `${JSON.stringify({ version: '1.4.5', executable: '/opt/homebrew/bin/bun' })}\n`
  }

  // Act
  const bun = await requireBunTestRuntime(runProgram, '/Users/learner')

  // Assert
  assert.deepEqual(bun, {
    executable: '/opt/homebrew/bin/bun',
    version: '1.4.5',
  })
})
