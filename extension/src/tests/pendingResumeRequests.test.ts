import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PendingResumeRequests } from '../utils/pendingResumeRequests'

// protects=a continue the adapter accepted lets only the threads it names run on; fails_when=a continue answered with allThreadsContinued false still ends every pause of the session; no_claim=how a debugger closes its pauses
test('a continue answered with allThreadsContinued false runs on its own thread only', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  resumes.noteRequest('session-1', {
    type: 'request',
    seq: 7,
    command: 'continue',
    arguments: { threadId: 2 },
  })

  // Act
  const ranOn = resumes.takeAnswered('session-1', {
    type: 'response',
    seq: 9,
    request_seq: 7,
    command: 'continue',
    success: true,
    body: { allThreadsContinued: false },
  })

  // Assert
  assert.deepEqual(ranOn, { threadId: 2 })
})

// protects=a continue without allThreadsContinued false resumes every thread of the session; fails_when=other paused threads of the session stay listed after the continue; no_claim=the adapter's own continued events
test('a continue the adapter accepted without allThreadsContinued runs on every thread', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  resumes.noteRequest('session-1', {
    type: 'request',
    seq: 3,
    command: 'continue',
    arguments: { threadId: 4 },
  })

  // Act
  const ranOn = resumes.takeAnswered('session-1', {
    type: 'response',
    seq: 5,
    request_seq: 3,
    command: 'continue',
    success: true,
  })

  // Assert
  assert.deepEqual(ranOn, { threadId: undefined })
})

// protects=a resume the adapter refused leaves the thread paused; fails_when=a refused continue ends the pause and stales its continue arguments; no_claim=why the adapter refused
test('a refused continue leaves its thread paused', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  resumes.noteRequest('session-1', {
    type: 'request',
    seq: 11,
    command: 'continue',
    arguments: { threadId: 1 },
  })

  // Act
  const ranOn = resumes.takeAnswered('session-1', {
    type: 'response',
    seq: 12,
    request_seq: 11,
    command: 'continue',
    success: false,
    message: 'not paused',
  })

  // Assert
  assert.equal(ranOn, undefined)
})

// protects=a single-thread step runs on its own thread, and a request that is no resume is never remembered; fails_when=a singleThread step ends every pause, or an evaluate answer ends a pause; no_claim=stepping behaviour of any adapter
test('a single-thread step runs on its own thread and an evaluate answer resumes nothing', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  resumes.noteRequest('session-1', {
    type: 'request',
    seq: 20,
    command: 'next',
    arguments: { threadId: 3, singleThread: true },
  })
  resumes.noteRequest('session-1', {
    type: 'request',
    seq: 21,
    command: 'evaluate',
    arguments: { expression: 'value' },
  })

  // Act
  const stepRanOn = resumes.takeAnswered('session-1', {
    type: 'response',
    seq: 22,
    request_seq: 20,
    command: 'next',
    success: true,
  })
  const evaluateRanOn = resumes.takeAnswered('session-1', {
    type: 'response',
    seq: 23,
    request_seq: 21,
    command: 'evaluate',
    success: true,
  })

  // Assert
  assert.deepEqual(stepRanOn, { threadId: 3 })
  assert.equal(evaluateRanOn, undefined)
})

// protects=the waiting requests of an ended session are dropped while other sessions' stay; fails_when=a terminated session's request is answered later or another session's request is lost; no_claim=which debugger calls it
test('forgetting a session drops its waiting resumes and keeps another session’s', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  for (const sessionId of ['session-1', 'session-2'])
    resumes.noteRequest(sessionId, {
      type: 'request',
      seq: 30,
      command: 'continue',
      arguments: { threadId: 1 },
    })

  // Act
  resumes.forgetSession('session-1')
  const answer = (sessionId: string) =>
    resumes.takeAnswered(sessionId, {
      type: 'response',
      seq: 31,
      request_seq: 30,
      command: 'continue',
      success: true,
      body: { allThreadsContinued: true },
    })

  // Assert
  assert.equal(answer('session-1'), undefined)
  assert.deepEqual(answer('session-2'), { threadId: undefined })
})

// protects=the answer to a resume names the newest stop that existed when the request was sent, so a debugger resumes no later stop; fails_when=the token noted with the request is dropped or replaced by a later one; no_claim=how a debugger numbers its stops
test('an answered resume carries the newest stop token noted with its request', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  resumes.noteRequest(
    'session-1',
    {
      type: 'request',
      seq: 40,
      command: 'continue',
      arguments: { threadId: 3 },
    },
    5,
  )

  // Act
  const ranOn = resumes.takeAnswered('session-1', {
    type: 'response',
    seq: 41,
    request_seq: 40,
    command: 'continue',
    success: true,
    body: { allThreadsContinued: false },
  })

  // Assert
  assert.deepEqual(ranOn, { threadId: 3, newestStopToken: 5 })
})

// Value: protects=a resume sent before any stop existed (token 0) still carries that token, so its late answer resumes no stop that arrived meanwhile; fails_when=the token is dropped as falsy and the answer then reads as resuming every stop; why_new=the existing token test only uses 5; seam=none; no_claim=how a debugger numbers its stops
test('an answered resume sent before any stop existed carries the zero stop token', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  resumes.noteRequest(
    'session-1',
    {
      type: 'request',
      seq: 50,
      command: 'next',
      arguments: { threadId: 4 },
    },
    0,
  )

  // Act
  const ranOn = resumes.takeAnswered('session-1', {
    type: 'response',
    seq: 51,
    request_seq: 50,
    command: 'next',
    success: true,
  })

  // Assert
  assert.deepEqual(ranOn, { threadId: undefined, newestStopToken: 0 })
})

// protects=a waiting continue covers the stops that existed when it was sent and leaves a later stop alone, and a request for one thread leaves another thread's stop alone; fails_when=a stop newer than the request, or a stop of another thread under a single-thread request, counts as covered, so the debugger judges an arrival by a Continue that cannot end its pause (Cycle 0153 ship pass 1 OV4); no_claim=the debugger's window handling
test('a waiting continue covers the older stops of its threads only', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  resumes.noteRequest(
    'session-1',
    {
      type: 'request',
      seq: 7,
      command: 'continue',
      arguments: { threadId: 2, singleThread: true },
    },
    5,
  )

  // Act
  const olderOnItsThread = resumes.coveringRequestSeqs('session-1', {
    threadId: 2,
    token: 5,
  })
  const newerOnItsThread = resumes.coveringRequestSeqs('session-1', {
    threadId: 2,
    token: 6,
  })
  const olderOnAnotherThread = resumes.coveringRequestSeqs('session-1', {
    threadId: 3,
    token: 4,
  })
  const olderInAnotherSession = resumes.coveringRequestSeqs('session-2', {
    threadId: 2,
    token: 4,
  })

  // Assert
  assert.deepEqual(olderOnItsThread, [7])
  assert.deepEqual(newerOnItsThread, [])
  assert.deepEqual(olderOnAnotherThread, [])
  assert.deepEqual(olderInAnotherSession, [])
})

// protects=a response is recognised as the answer to a waiting resume until the answer was taken, so a refused Continue can be told from the reply to another request; fails_when=isPending stays true after takeAnswered or answers true for a request that is no resume; no_claim=the debugger's window handling
test('a response is pending as a resume answer until it was taken', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  resumes.noteRequest('session-1', {
    type: 'request',
    seq: 7,
    command: 'continue',
    arguments: { threadId: 2 },
  })
  resumes.noteRequest('session-1', {
    type: 'request',
    seq: 8,
    command: 'stackTrace',
    arguments: { threadId: 2 },
  })

  // Act
  const beforeAnswer = resumes.isPending('session-1', 7)
  const notAResume = resumes.isPending('session-1', 8)
  resumes.takeAnswered('session-1', {
    type: 'response',
    seq: 9,
    request_seq: 7,
    command: 'continue',
    success: false,
  })

  // Assert
  assert.equal(beforeAnswer, true)
  assert.equal(notAResume, false)
  assert.equal(resumes.isPending('session-1', 7), false)
})

// Value: protects=the first stop behind a step, which stands for the learner, and every stop after it, which does not; fails_when=a stop is told to follow a step twice, a continue since the step is not seen, a step of another thread counts, or a step answered behind its own stop marks the next one; why_new=the tracker did not know steps from continues; seam=the tracker alone, with requests and answers as js-debug orders them
test('only the first stop behind a step of its own thread follows a step', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  const send = (seq: number, command: string, threadId: number): void =>
    resumes.noteRequest('session-1', {
      type: 'request',
      seq,
      command,
      arguments: { threadId },
    })
  const accept = (seq: number, command: string): unknown =>
    resumes.takeAnswered('session-1', {
      type: 'response',
      seq: seq + 100,
      request_seq: seq,
      command,
      success: true,
    })
  const isLanding = (threadId = 1): boolean =>
    resumes.takeStepTo('session-1', threadId)

  // Act
  const withoutStep = isLanding()
  send(1, 'next', 1)
  accept(1, 'next')
  const onAnotherThread = isLanding(2)
  const landing = isLanding()
  const stopAfterThat = isLanding()
  send(2, 'stepIn', 1)
  const landingBeforeTheAnswer = isLanding()
  accept(2, 'stepIn')
  const stopBehindTheLateAnswer = isLanding()
  send(3, 'stepOut', 1)
  accept(3, 'stepOut')
  send(4, 'continue', 1)
  accept(4, 'continue')
  const afterAContinue = isLanding()

  // Assert
  assert.deepEqual(
    {
      withoutStep,
      onAnotherThread,
      landing,
      stopAfterThat,
      landingBeforeTheAnswer,
      stopBehindTheLateAnswer,
      afterAContinue,
    },
    {
      withoutStep: false,
      onAnotherThread: false,
      landing: true,
      stopAfterThat: false,
      landingBeforeTheAnswer: true,
      stopBehindTheLateAnswer: false,
      afterAContinue: false,
    },
  )
})

// Value: protects=a recorded stop in a loop that is reached twice before the adapter answered one step: only the first of the two stands for the learner; fails_when=the second hit is taken for another landing of the same step, so the server stands without a reason; why_new=one stop behind an unanswered step was tested; seam=the tracker alone
test('a step that waits for its answer leads to one stop only', () => {
  // Arrange
  const resumes = new PendingResumeRequests()
  resumes.noteRequest('session-1', {
    type: 'request',
    seq: 1,
    command: 'next',
    arguments: { threadId: 1 },
  })

  // Act
  const first = resumes.takeStepTo('session-1', 1)
  const second = resumes.takeStepTo('session-1', 1)

  // Assert
  assert.equal(first, true)
  assert.equal(second, false)
})
