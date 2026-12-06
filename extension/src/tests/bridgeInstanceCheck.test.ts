import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createBridgeInstanceCheck,
  type ConnectedInstance,
  type InstanceCheckReaders,
} from '../utils/bridgeInstanceCheck'

const CONNECTED: ConnectedInstance = {
  instanceId: '11111111-1111-4111-8111-111111111111',
  url: 'http://127.0.0.1:1/mcp',
}

/**
 * Makes readers whose descriptor read is answered by the test, by hand, and counts how many reads were started.
 * @param isOwnerGone - What the owner check answers.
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
      readDescriptor: () => {
        started += 1
        return new Promise<ConnectedInstance>((resolve, reject) => {
          waiting.push((answer) =>
            answer instanceof Error ? reject(answer) : resolve(answer),
          )
        })
      },
      isOwnerGone: () => Promise.resolve(isOwnerGone),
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

// Value: protects=a bridge that serves several requests at once: they share the one descriptor read that is outstanding; fails_when=each request starts its own read (three requests then start three reads); no_claim=a read that does not finish (the next test)
test('checks made while a read is outstanding share that read', async () => {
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
  // Assert
  assert.deepEqual(await Promise.all(standing), [true, true, true])
  assert.equal(readsStarted(), 1)
})

// Value: protects=a bridge whose descriptor read stopped answering (a file system that hangs): every check answers gone after its own wait and starts no second read while that one is outstanding, then reads again once it settled; fails_when=a check that gave up waiting lets the next one start another read, or the stuck read blocks the checks for ever; no_claim=the real bound of a request (the test gives its own, short one)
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
  assert.equal(readsStarted(), 2)
})
