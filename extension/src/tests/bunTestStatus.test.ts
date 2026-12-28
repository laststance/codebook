import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { NODE_TEST_PROFILE } from '../constants'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { StudyEnvironment } from '../runtime'
import { createBunTestReadinessCheck } from '../utils/createBunTestReadinessCheck'
import type { RunBunProgram } from '../utils/resolveBunRuntime'

import { createHarness } from './helpers'

/** The beginning of the sentence for a repository without a Vitest. */
const NO_VITEST =
  'No Vitest was found. A test of the runner that Node brings (node:test) needs none.'

/** What codebook_status says beside bunTest about the runner `ready` answers for. */
const READINESS_NOTE =
  // pregate-literal: API_VERSION=1.47 the note names the APIs that added bun-test and node-native, not only the current API
  'ready and missing answer for adapter "vitest-node" (vitestSearch names what the search for a usable Vitest found). A start with adapter "bun-test" (API 1.47) needs bunTest.ready instead of that Vitest, and no external Node; bunTest.missing names what Bun lacks, and every missing entry other than the Vitest search\'s and the external Node\'s (codebook.nodeExecutable) applies to it too. A start with adapter "node-native" (API 1.55) runs on the external Node 24+ (codebook.nodeExecutable) and native debugger, needing neither Vitest nor Bun. So does one with adapter "jest" or "mocha" (API 1.74); the members jest and mocha, present when the repository uses that runner, list the folders whose tests it runs, and otherRunners those of tape, uvu, tap, Jasmine and AVA, each with what runs a test there.'

/** A Bun reader that answers as a Bun 1.4.5 on the PATH does. */
const bunOnPath: RunBunProgram = async (program) => {
  if (program !== 'bun')
    throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
  return `${JSON.stringify({ version: '1.4.5', executable: '/opt/homebrew/bin/bun' })}\n`
}

/** A Bun reader on a machine without Bun. */
const noBun: RunBunProgram = async () => {
  throw Object.assign(new Error('spawn bun ENOENT'), { code: 'ENOENT' })
}

/** The sentence codebook_status gives under bunTest in a native Windows window. */
const NATIVE_WINDOWS =
  'node-test\'s adapter "bun-test" needs macOS, Linux or WSL; native Windows is not supported yet.'

/**
 * Prepares a service whose node-test profile has its run factory and history store, whose environment reports the given node-test prerequisites, and whose Bun check is the real one over a scripted Bun reader.
 * @param inputs - The node-test prerequisites the environment reports, the Bun reader, the check's wait, the reader of the Bun file's stamp and the system the check runs on.
 * @returns The harness and its service.
 * @example const { harness, service } = await bunTestStatusService({ nodeTest, runProgram: bunOnPath })
 */
async function bunTestStatusService(inputs: {
  nodeTest: {
    ready: boolean
    missing: string[]
    vitestSearch: 'usable' | 'none'
  }
  runProgram: RunBunProgram
  waitMs?: number
  fileStampOf?: (path: string) => Promise<string | undefined>
  platform?: NodeJS.Platform
}) {
  const harness = await createHarness(),
    { service } = harness
  service.nodeHistoryStore = new NodeTestHistoryStore(
    join(harness.directory, '.learning'),
    '0'.repeat(64),
  )
  service.environment.createNodeTestRun = async () => {
    throw new Error('no node-test run starts in a status test')
  }
  service.environment.prerequisites = async () => ({
    ready: true,
    missing: [],
    profiles: { [NODE_TEST_PROFILE]: inputs.nodeTest },
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: inputs.runProgram,
    ...(inputs.waitMs === undefined ? {} : { waitMs: inputs.waitMs }),
    ...(inputs.fileStampOf === undefined
      ? {}
      : { fileStampOf: inputs.fileStampOf }),
    ...(inputs.platform === undefined ? {} : { platform: inputs.platform }),
  })
  service.environment.bunTestReadiness = () =>
    checkBunTest('/opt/homebrew/bin', '/Users/learner')
  return { harness, service }
}

/** Resolves with what the promise answers, or with 'hung' when it has not answered within the bound; the bound's timer is cleared either way. */
async function withinBound<Value>(
  promise: Promise<Value>,
  boundMs: number,
): Promise<Value | 'hung'> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<'hung'>((resolve) => {
        timer = setTimeout(() => resolve('hung'), boundMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// protects=an agent reading codebook_status learns that a bun-test run can find its Bun here although no Vitest was found, with the sentence that says which runner ready answers for; fails_when=bunTest is absent from the node-test prerequisites, a usable Bun turns ready true or adds to missing, or the readiness sentence is absent; no_claim=a real Bun (the check's own tests use scripted readers) or that a bun-test start succeeds
test('codebook_status names a usable Bun for bun-test beside the Vitest search, and ready keeps its Vitest meaning', async () => {
  // Arrange
  const { harness, service } = await bunTestStatusService({
    nodeTest: { ready: false, missing: [NO_VITEST], vitestSearch: 'none' },
    runProgram: bunOnPath,
  })
  try {
    // Act
    const status = await service.status()

    // Assert
    const profile = status.profiles.find(
      (candidate) => candidate.id === NODE_TEST_PROFILE,
    )
    assert.deepEqual(profile?.prerequisites, {
      ready: false,
      missing: [NO_VITEST],
      vitestSearch: 'none',
      bunTest: { ready: true, missing: [], version: '1.4.5' },
      readiness: READINESS_NOTE,
    })
  } finally {
    await harness.close()
  }
})

// protects=codebook_status naming a missing Bun for bun-test while a vitest-node start stays ready; fails_when=the Bun sentence reaches the profile's own missing list or turns its ready false, so a Vitest run looks blocked by Bun, or bunTest reads ready without a Bun; no_claim=the wording of every Bun finding (the check's own tests)
test('codebook_status names a missing Bun under bunTest without making the Vitest-ready node-test profile not ready', async () => {
  // Arrange
  const { harness, service } = await bunTestStatusService({
    nodeTest: { ready: true, missing: [], vitestSearch: 'usable' },
    runProgram: noBun,
  })
  try {
    // Act
    const status = await service.status()

    // Assert
    const profile = status.profiles.find(
      (candidate) => candidate.id === NODE_TEST_PROFILE,
    )
    assert.deepEqual(profile?.prerequisites, {
      ready: true,
      missing: [],
      vitestSearch: 'usable',
      bunTest: {
        ready: false,
        missing: [
          `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and no bun was found (the first bun on the editor's PATH, then ~/.bun/bin/bun). Ask the learner to install Bun 1.4.4 or later (https://bun.sh) so that \`bun\` is on the editor's PATH or in ~/.bun/bin and to reload the editor window, then call codebook_status again.`,
        ],
      },
      readiness: READINESS_NOTE,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=an agent reading codebook_status in a native Windows window learns from bunTest, before any start, that a bun-test run cannot run there, and no Bun is asked, while the node-test profile's own ready and missing keep answering for Vitest; fails_when=bunTest reads ready with the Bun found (a start then launches a Bun whose attach needs /bin/ps and cannot finish), names no reason, or the Windows sentence reaches the profile's own missing list and turns a Vitest-ready profile not ready; why_new=the status check never looked at the system (outside voice finding 6); seam=none; no_claim=a real Windows host, or the start's own refusal (environmentBunTestStart tests)
test('codebook_status in a native Windows window reads bunTest not ready with why, asks no Bun and keeps the Vitest-ready profile ready', async () => {
  // Arrange
  const asked: string[] = []
  const recordedBunOnPath: RunBunProgram = async (program, args) => {
    asked.push(program)
    return bunOnPath(program, args)
  }
  const { harness, service } = await bunTestStatusService({
    nodeTest: { ready: true, missing: [], vitestSearch: 'usable' },
    runProgram: recordedBunOnPath,
    platform: 'win32',
  })
  try {
    // Act
    const status = await service.status()

    // Assert
    const profile = status.profiles.find(
      (candidate) => candidate.id === NODE_TEST_PROFILE,
    )
    assert.deepEqual(profile?.prerequisites, {
      ready: true,
      missing: [],
      vitestSearch: 'usable',
      bunTest: { ready: false, missing: [NATIVE_WINDOWS] },
      readiness: READINESS_NOTE,
    })
    assert.deepEqual(asked, [])
  } finally {
    await harness.close()
  }
})

// protects=codebook_status answering while the learner's Bun hangs: the chat gets the status with Bun named as not answering instead of waiting on the probe; fails_when=status waits for a Bun that never answers, or reports that Bun as ready; no_claim=the real probe's own deadline and the end of its process tree (runBunProgram's tests)
test('codebook_status answers within its bound while Bun never answers, naming Bun as not answering', async () => {
  // Arrange
  const neverAnswers: RunBunProgram = () => new Promise<string>(() => {})
  const { harness, service } = await bunTestStatusService({
    nodeTest: { ready: true, missing: [], vitestSearch: 'usable' },
    runProgram: neverAnswers,
    waitMs: 100,
  })
  try {
    // Act
    const status = await withinBound(service.status(), 10_000)

    // Assert
    assert.notEqual(
      status,
      'hung',
      'codebook_status must answer while Bun hangs',
    )
    const profile =
      status === 'hung'
        ? undefined
        : status.profiles.find(
            (candidate) => candidate.id === NODE_TEST_PROFILE,
          )
    assert.deepEqual(
      profile?.prerequisites && 'bunTest' in profile.prerequisites
        ? profile.prerequisites.bunTest
        : undefined,
      {
        ready: false,
        missing: [
          `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) did not answer \`bun -e\` within 0.1 seconds. Call codebook_status again; if Bun still does not answer, ask the learner to check that \`bun --version\` works in a terminal.`,
        ],
      },
    )
  } finally {
    await harness.close()
  }
})

// protects=codebook_status answering while the remembered Bun's file sits on a home folder whose file system stopped answering (NFS, SMB): the chat gets the status with Bun named as not answering instead of waiting on that file; fails_when=the status call waits for the remembered Bun's file read without a bound; no_claim=a real network file system, or the probe's own deadline
test('codebook_status answers within its bound while the remembered Bun file stops answering, naming Bun as not answering', async () => {
  // Arrange
  let fileAnswers = true
  const { harness, service } = await bunTestStatusService({
    nodeTest: { ready: true, missing: [], vitestSearch: 'usable' },
    runProgram: bunOnPath,
    waitMs: 100,
    fileStampOf: () =>
      fileAnswers
        ? Promise.resolve('41203398:1790000000123456789:61734320')
        : new Promise<string | undefined>(() => {}),
  })
  try {
    // The first status call remembers the usable Bun; then its file stops answering.
    await service.status()
    fileAnswers = false

    // Act
    const status = await withinBound(service.status(), 10_000)

    // Assert
    assert.notEqual(
      status,
      'hung',
      'codebook_status must answer while the remembered Bun file hangs',
    )
    const profile =
      status === 'hung'
        ? undefined
        : status.profiles.find(
            (candidate) => candidate.id === NODE_TEST_PROFILE,
          )
    assert.deepEqual(
      profile?.prerequisites && 'bunTest' in profile.prerequisites
        ? profile.prerequisites.bunTest
        : undefined,
      {
        ready: false,
        missing: [
          `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) did not answer \`bun -e\` within 0.1 seconds. Call codebook_status again; if Bun still does not answer, ask the learner to check that \`bun --version\` works in a terminal.`,
        ],
      },
    )
  } finally {
    await harness.close()
  }
})

// protects=an agent can read from codebook_status which runners the node-test profile takes, while a reader of the old single adapter still finds vitest-node there; fails_when=adapters is missing or omits bun-test, adapter stops reading vitest-node, or the description still names Vitest as the only runner; no_claim=that either runner starts here (prerequisites answer that)
test("codebook_status's node-test profile names every runner and keeps vitest-node as its adapter", async () => {
  // Arrange
  const { harness, service } = await bunTestStatusService({
    nodeTest: { ready: true, missing: [], vitestSearch: 'usable' },
    runProgram: bunOnPath,
  })
  try {
    // Act
    const status = await service.status()

    // Assert
    const profile = status.profiles.find(
      (candidate) => candidate.id === NODE_TEST_PROFILE,
    )
    assert.deepEqual(
      {
        adapter: profile && 'adapter' in profile ? profile.adapter : undefined,
        adapters:
          profile && 'adapters' in profile ? profile.adapters : undefined,
        description: profile?.description,
      },
      {
        adapter: 'vitest-node',
        adapters: ['vitest-node', 'bun-test', 'node-native', 'jest', 'mocha'],
        description:
          // pregate-literal: API_VERSION=1.47 the profile description names the APIs that added bun-test and node-native, not only the current API
          "Run one cited repository test (Vitest on Node, Bun's test runner from API 1.47, Node's built-in test runner from API 1.55, or the project's own Jest or Mocha from API 1.74) with ordered native source stops.",
      },
    )
  } finally {
    await harness.close()
  }
})

// protects=a Bun check that fails outright still leaves codebook_status answering, with bunTest not ready and its cause free of private paths; fails_when=the failure rejects the whole status call, reads as ready, or names the repository's absolute path; no_claim=which failures the real check can raise (it is written never to reject)
test('a Bun check that fails reads as a not-ready bunTest with its cause sanitized', async () => {
  // Arrange
  const { harness, service } = await bunTestStatusService({
    nodeTest: { ready: true, missing: [], vitestSearch: 'usable' },
    runProgram: bunOnPath,
  })
  const failingCheck: StudyEnvironment['bunTestReadiness'] = async () => {
    throw new Error(
      `EACCES: permission denied, stat '${harness.directory}/node_modules/.bin/bun'`,
    )
  }
  service.environment.bunTestReadiness = failingCheck
  try {
    // Act
    const status = await service.status()

    // Assert
    const profile = status.profiles.find(
      (candidate) => candidate.id === NODE_TEST_PROFILE,
    )
    assert.deepEqual(
      profile?.prerequisites && 'bunTest' in profile.prerequisites
        ? profile.prerequisites.bunTest
        : undefined,
      {
        ready: false,
        missing: [
          "EACCES: permission denied, stat '<storage>/node_modules/.bin/bun'",
        ],
      },
    )
  } finally {
    await harness.close()
  }
})
