import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import {
  createBridgeInstanceCheck,
  type ConnectedInstance,
  type DescriptorSnapshot,
  type InstanceCheckReaders,
} from '../utils/bridgeInstanceCheck'

import { createFolders, writeDescriptor } from './utils/devinMcpBridgeHarness'

const CONNECTED: ConnectedInstance = {
  instanceId: '11111111-1111-4111-8111-111111111111',
  url: 'http://127.0.0.1:1/mcp',
}

/** The writer every read answered by hand records. */
const WRITER = { pid: 4242, hostname: 'workstation' }

/**
 * Makes readers whose descriptor read is answered by the test, by hand, and counts how many reads were started; each answered read records {@link WRITER} as its writer.
 * @param isOwnerGone - Whether the owner check finds that writer gone instead of running.
 * @returns The readers, the number of reads started so far, and the function that answers every read that waits.
 */
function readersAnsweredByHand(isOwnerGone = false): {
  readers: InstanceCheckReaders
  readsStarted: () => number
  answerReads: (answer: ConnectedInstance | Error) => void
} {
  let started = 0
  const waiting: ((answer: ConnectedInstance | Error) => void)[] = []
  return {
    readers: {
      readSnapshot: () => {
        started += 1
        return new Promise<DescriptorSnapshot>((resolve, reject) => {
          waiting.push((answer) =>
            answer instanceof Error
              ? reject(answer)
              : resolve({ ...answer, owner: WRITER }),
          )
        })
      },
      isOwnerAlive: () => Promise.resolve(!isOwnerGone),
    },
    readsStarted: () => started,
    answerReads: (answer): void => {
      for (const answerRead of waiting.splice(0)) answerRead(answer)
    },
  }
}

// Value: protects=an Antigravity bridge whose window stands: the check lets every request through; fails_when=a descriptor that names the connected instance at its endpoint and a running host is answered as gone (every request of every Antigravity window would then be held back); no_claim=the reads of a real file (the bridge tests read real descriptors)
test('a descriptor that names the connected instance and a running extension host stands', async () => {
  // Arrange
  const { readers, answerReads } = readersAnsweredByHand(false)
  const instanceStands = createBridgeInstanceCheck(
    '/agent/x.connection.json',
    CONNECTED,
    readers,
  )
  // Act
  const standing = instanceStands()
  answerReads(CONNECTED)
  // Assert
  assert.equal(await standing, true)
})

// Value: protects=an Antigravity learner whose extension host crashed and left its descriptor beside an endpoint another program may hold: the check answers gone; fails_when=a descriptor that names the connected instance counts as standing although the process that wrote it is gone; no_claim=how the owner is judged (its own tests cover process ids, boots and process starts)
test('a descriptor whose extension host is gone does not stand although it names the connected instance', async () => {
  // Arrange
  const { readers, answerReads } = readersAnsweredByHand(true)
  const instanceStands = createBridgeInstanceCheck(
    '/agent/x.connection.json',
    CONNECTED,
    readers,
  )
  // Act
  const standing = instanceStands()
  answerReads(CONNECTED)
  // Assert
  assert.equal(await standing, false)
})

// Value: protects=the bridge never throwing at a request for a descriptor that cannot be read (removed, replaced, not private): the check answers gone, so the request is held back as one that did not run; fails_when=a failed read rejects the check, which the bridge would pass on as a failure of another kind; no_claim=which failure the file system reports
test('a descriptor that cannot be read does not stand', async () => {
  // Arrange
  const { readers, answerReads } = readersAnsweredByHand()
  const instanceStands = createBridgeInstanceCheck(
    '/agent/x.connection.json',
    CONNECTED,
    readers,
  )
  // Act
  const standing = instanceStands()
  answerReads(new Error('ENOENT: no such file'))
  // Assert
  assert.equal(await standing, false)
})

// Value: protects=a bridge that serves several requests at once: the checks that arrive while a read runs share the one read that follows it; fails_when=each request starts its own read (three requests then start three reads); no_claim=a read that does not finish (a test below)
test('checks made while a read runs share the one read that follows it', async () => {
  // Arrange
  const { readers, readsStarted, answerReads } = readersAnsweredByHand()
  const instanceStands = createBridgeInstanceCheck(
    '/agent/x.connection.json',
    CONNECTED,
    readers,
  )
  // Act
  const standing = [instanceStands(), instanceStands(), instanceStands()]
  answerReads(CONNECTED)
  await waitUntil(() => readsStarted() === 2, 'the read that follows', 5_000)
  answerReads(CONNECTED)
  // Assert
  assert.deepEqual(await Promise.all(standing), [true, true, true])
  assert.equal(readsStarted(), 2)
})

// Value: protects=Codebook's bearer token when the window goes away while a read of its descriptor runs: a check asked after that read began is answered by a read that began after it, so a look taken before the window went away never lets a later request through; fails_when=a later check joins the read that began before it and answers that the window stands; no_claim=the moment between a stop's close of the server and its removal of the descriptor
test('a check made while an earlier read runs is answered by a read that began after it', async () => {
  // Arrange
  const { readers, readsStarted, answerReads } = readersAnsweredByHand()
  const instanceStands = createBridgeInstanceCheck(
    '/agent/x.connection.json',
    CONNECTED,
    readers,
  )
  const earlierCheck = instanceStands()
  // Act
  const laterCheck = instanceStands()
  answerReads(CONNECTED)
  const earlierAnswer = await earlierCheck
  await waitUntil(() => readsStarted() === 2, 'the read that follows', 5_000)
  answerReads(new Error('ENOENT: no such file'))
  // Assert
  assert.equal(earlierAnswer, true)
  assert.equal(await laterCheck, false)
})

// Value: protects=a bridge whose descriptor read stopped answering (a file system that hangs): every check answers gone after its own wait and starts no second read while that one runs, then reads again once it settled; fails_when=a check that gave up waiting lets the next one start another read, or the stuck read blocks the checks for ever; no_claim=the real bound of a request (the test gives its own, short one)
test('a read that outlives the wait answers gone to every check and is the only read until it settles', async () => {
  // Arrange
  const { readers, readsStarted, answerReads } = readersAnsweredByHand()
  const instanceStands = createBridgeInstanceCheck(
    '/agent/x.connection.json',
    CONNECTED,
    readers,
  )
  // Act
  const firstAnswer = await instanceStands(20)
  const secondAnswer = await instanceStands(20)
  const readsWhileStuck = readsStarted()
  const lateCheck = instanceStands(60_000)
  answerReads(CONNECTED)
  await waitUntil(() => readsStarted() === 2, 'the read that follows', 5_000)
  answerReads(CONNECTED)
  const lateAnswer = await lateCheck
  const afterSettling = instanceStands()
  answerReads(CONNECTED)
  const answerAfterSettling = await afterSettling
  // Assert
  assert.equal(firstAnswer, false)
  assert.equal(secondAnswer, false)
  assert.equal(readsWhileStuck, 1)
  assert.equal(lateAnswer, true)
  assert.equal(answerAfterSettling, true)
  assert.equal(readsStarted(), 3)
})

const POSIX_ONLY = { skip: process.platform === 'win32' }

// Value: protects=every Antigravity request of a window that stands: a descriptor that this running process wrote, read from disk with the bridge's own readers, is confirmed and the request goes out; fails_when=the confirmation of a live writer fails (its process id, its boot or its start no longer match what the check reads here), so every request of every Antigravity window is held back; no_claim=a Windows writer (the bridge serves Antigravity on macOS and Linux)
test(
  'a descriptor on disk written by a running process of this machine stands',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    const descriptorPath = await writeDescriptor(
      agentDir,
      0,
      workspace,
      process.pid,
    )
    const instanceStands = createBridgeInstanceCheck(descriptorPath, CONNECTED)
    // Act
    const standing = await instanceStands()
    // Assert
    assert.equal(standing, true)
  },
)

// Value: protects=Codebook's bearer token when the window's descriptor no longer says which process wrote it (a descriptor of another build, or one that vanished between two reads of the old check, which then found no owner): the check answers gone, so nothing is sent; fails_when=an owner the check could not read is taken for one that may still run, so the request and the token go to the endpoint; no_claim=which program holds the endpoint
test(
  'a descriptor on disk that records no process of its writer does not stand',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    const descriptorPath = await writeDescriptor(
      agentDir,
      0,
      workspace,
      process.pid,
      { pid: undefined },
    )
    const instanceStands = createBridgeInstanceCheck(descriptorPath, CONNECTED)
    // Act
    const standing = await instanceStands()
    // Assert
    assert.equal(standing, false)
  },
)

// Value: protects=Codebook's bearer token when the window's descriptor names another machine as its writer (a home folder two computers share): the bridge cannot see that process, so it answers gone and sends nothing; fails_when=a writer that cannot be probed here counts as running; no_claim=a machine that shares this host name
test(
  'a descriptor on disk whose writer names another machine does not stand',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    const descriptorPath = await writeDescriptor(
      agentDir,
      0,
      workspace,
      process.pid,
      { hostname: 'another-machine-than-this-one' },
    )
    const instanceStands = createBridgeInstanceCheck(descriptorPath, CONNECTED)
    // Act
    const standing = await instanceStands()
    // Assert
    assert.equal(standing, false)
  },
)

// Value: protects=Codebook's bearer token when the writer's recorded start is of another system (a Windows window's descriptor read from WSL): the start of the process that has its id here cannot be compared with it, so the writer is not confirmed and nothing is sent; fails_when=a start that cannot be compared counts as a match; no_claim=two pid namespaces of one Linux kernel
test(
  'a descriptor on disk whose writer recorded the start of another system does not stand',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { agentDir, workspace } = await createFolders(context)
    const descriptorPath = await writeDescriptor(
      agentDir,
      0,
      workspace,
      process.pid,
      { processStart: 'win:2026-10-05T09:12:33.1234567Z' },
    )
    const instanceStands = createBridgeInstanceCheck(descriptorPath, CONNECTED)
    // Act
    const standing = await instanceStands()
    // Assert
    assert.equal(standing, false)
  },
)
