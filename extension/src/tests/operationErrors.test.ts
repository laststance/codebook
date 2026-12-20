import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ERROR_RECOVERY, StudyError } from '../errors'
import { createLearnerSecretAsker } from '../utils/createLearnerSecretAsker'
import {
  describeOperationFailureDetails,
  describeOperationFailureRecovery,
} from '../utils/describeOperationFailureDetails'
import { formatRefusalFailure } from '../utils/formatRefusalFailure'
import { refusalFailureOf } from '../utils/refusalFailureOf'

const CHAT_CODES = [
  'OPTION_NOT_AVAILABLE',
  'INPUT_NOT_ACCEPTED',
  'CONTROL_KIND_NOT_SUPPORTED',
  'SECRET_INPUT_FROM_CHAT',
  'SECRET_INPUT_VISIBLE',
  'NAVIGATION_BEFORE_LAST_OPERATION',
  'NAVIGATION_NOT_SETTLED',
  'OPERATION_AFTER_NOT_MET',
  'RUN_FAILED_UNEXPECTEDLY',
] as const

// protects=DES-7: every operation code names its audience and a non-empty recovery, the learner for OPERATIONS_NOT_CONFIRMED and the chat for the configuration and failure codes; fails_when=a code has no audience, no recovery, or the wrong audience; no_claim=the wording is helpful (reviewed in the DX phase)
test('every operation code names its audience and a recovery', () => {
  // Arrange, Act
  const learner = ERROR_RECOVERY.OPERATIONS_NOT_CONFIRMED
  // Assert
  assert.match(learner, /^Audience: learner\. .{40,}/)
  for (const code of CHAT_CODES)
    assert.match(ERROR_RECOVERY[code], /^Audience: chat\. .{40,}/, code)
})

// protects=DX-5: OPERATION_AFTER_NOT_MET carries the exact recovery sentences of the contract; fails_when=any of the four sentences changes; no_claim=none beyond protects
test('the OPERATION_AFTER_NOT_MET recovery is the contract text', () => {
  // Arrange, Act, Assert
  assert.equal(
    ERROR_RECOVERY.OPERATION_AFTER_NOT_MET,
    "Audience: chat. Operation <n> was sent, but its result could not be confirmed. Changes the app made are not undone. Read the run's operation record and save the partial replay if useful. Do not run the flow again unless the learner asks. See codebook://help/repository-browser#OPERATION_AFTER_NOT_MET.",
  )
})

// protects=a run's coded failure text restores the operation code, its message and the static recovery; fails_when=a code is not restored, so an agent reads RUNTIME_FAILED; no_claim=none beyond protects
test('a run failure led by an operation code is restored as that code', () => {
  for (const code of CHAT_CODES) {
    // Arrange
    const text = formatRefusalFailure(
      code,
      'Operation 2 (Amount) was not sent.',
    )
    // Act
    const restored = refusalFailureOf(text)
    // Assert
    assert.deepEqual(restored, {
      code,
      message: 'Operation 2 (Amount) was not sent.',
    })
  }
})

// protects=DX-5: the error fields an agent decides a retry by: run, operation, configuration path, sent, side effects, a retry rule matching what was sent and the log id; fails_when=a field is missing or a sent operation is told to be retried; no_claim=the Output line (run tests)
test('the failure fields give the retry rule that matches what was sent', () => {
  // Arrange
  const notSent = {
    code: 'OPTION_NOT_AVAILABLE',
    operationIndex: 1,
    path: 'operations[0].value',
    sent: 'not-sent',
    sideEffects: 'none',
    logId: 'run-1#1',
  } as const
  // Act
  const fixable = describeOperationFailureDetails(notSent, 'codebook://run/1')
  const sent = describeOperationFailureDetails(
    { ...notSent, sent: 'sent', sideEffects: 'unknown' },
    'codebook://run/1',
  )
  // Assert
  assert.deepEqual(fixable, {
    runUri: 'codebook://run/1',
    operationIndex: 1,
    path: 'operations[0].value',
    sent: 'not-sent',
    sideEffects: 'none',
    retry: 'Fix the configuration, then start one new run.',
    logId: 'run-1#1',
  })
  assert.equal(sent.retry, 'Never retry automatically; ask the learner.')
  assert.equal(sent.sideEffects, 'unknown')
})

// protects=DX-5: a not-sent failure whose run already sent an earlier operation is never told to be rerun; fails_when=the retry rule keys on sent alone; no_claim=how the run derives sideEffects (run tests)
test('a not-sent failure with unknown side effects is not told to be rerun', () => {
  // Arrange
  const failure = {
    code: 'INPUT_NOT_ACCEPTED',
    operationIndex: 2,
    path: 'operations[1].selector',
    sent: 'not-sent',
    sideEffects: 'unknown',
    logId: 'run-1#2',
  } as const
  // Act
  const details = describeOperationFailureDetails(failure)
  // Assert
  assert.equal(details.retry, 'Never retry automatically; ask the learner.')
})

// Value: protects=MCP error recovery stays consistent with details.sideEffects "unknown" on pre-send operation refusals (for example OPTION_NOT_AVAILABLE after a standalone custom-Vite readiness GET or earlier operation); fails_when=recovery still tells the chat "Side effects: none" or to start one new run automatically; no_claim=how the run sets sideEffects (covered by configuredBrowserRun tests)
test('pre-send operation refusals with unknown side effects align recovery with asking the learner before any new run', () => {
  // Arrange
  const unknownSelect = {
    code: 'OPTION_NOT_AVAILABLE',
    operationIndex: 1,
    path: 'operations[0].value',
    sent: 'not-sent',
    sideEffects: 'unknown',
    logId: 'run-1#1',
  } as const
  const cleanSelect = {
    ...unknownSelect,
    sideEffects: 'none',
  } as const

  // Act
  const unknownRecovery = describeOperationFailureRecovery(
    'OPTION_NOT_AVAILABLE',
    unknownSelect,
  )
  const cleanRecovery = describeOperationFailureRecovery(
    'OPTION_NOT_AVAILABLE',
    cleanSelect,
  )

  // Assert
  assert.equal(cleanRecovery, undefined)
  assert.ok(unknownRecovery !== undefined)
  assert.match(unknownRecovery, /details\.sideEffects is "unknown"/)
  assert.match(unknownRecovery, /never retry automatically/i)
  assert.match(unknownRecovery, /Side effects: unknown\./)
  assert.equal(unknownRecovery.includes('Side effects: none'), false)
  assert.match(
    unknownRecovery,
    /codebook:\/\/help\/repository-browser#OPTION_NOT_AVAILABLE\./,
  )
})

// Value: protects=an agent reads the closed press reason from the error details and the recovery sentence names every reason; fails_when=reason is dropped from INPUT_NOT_ACCEPTED details, leaks onto another code, or a reason is missing from the recovery; no_claim=the run resource field (run tests)
test('a press refusal carries its reason in the error details and the recovery names every reason', () => {
  // Arrange
  const failure = {
    code: 'INPUT_NOT_ACCEPTED',
    operationIndex: 2,
    path: 'operations[1]',
    sent: 'not-sent',
    sideEffects: 'none',
    logId: 'run-1#2',
    reason: 'press-focus-in-text-entry',
  } as const
  // Act
  const details = describeOperationFailureDetails(failure)
  const otherCode = describeOperationFailureDetails({
    ...failure,
    code: 'OPTION_NOT_AVAILABLE',
  })
  // Assert
  assert.equal(details.reason, 'press-focus-in-text-entry')
  assert.equal('reason' in otherCode, false)
  for (const reason of [
    'press-target-not-focusable',
    'press-secret-control',
    'press-focus-in-text-entry',
    'press-focus-changed',
    'press-focus-in-frame',
    'press-after-already-holds',
  ])
    assert.ok(ERROR_RECOVERY.INPUT_NOT_ACCEPTED.includes(reason), reason)
})

// protects=the describe() of a StudyError shows its details beside the code and leaves an error without details as before; fails_when=details are dropped or appear on every error; no_claim=none beyond protects
test('a StudyError shows its details only when it has some', () => {
  // Arrange
  const plain = new StudyError('BUSY', 'Busy.')
  const detailed = new StudyError(
    'BUSY',
    'Busy.',
    'Busy.',
    undefined,
    undefined,
    {
      reason: 'action-mismatch',
    },
  )
  // Act, Assert
  assert.equal('details' in plain.describe(), false)
  assert.deepEqual(detailed.describe().details, { reason: 'action-mismatch' })
})

// protects=DX-3: the learner is asked in a masked input box titled with the repository and the operation, kept open when focus moves, and the box closes when the wait ends; fails_when=the box is not masked, is titled otherwise, stays open after an abort, or is shown for an already aborted wait; no_claim=the editor's real input box (a stand-in is injected)
test('the secret question is a masked input box titled repository and operation that closes when the wait aborts', async () => {
  // Arrange
  const shown: {
    password: true
    title: string
    ignoreFocusOut: true
    validateInput: (value: string) => string | undefined
  }[] = []
  let cancelled = 0
  let disposed = 0
  let answer: (value: string | undefined) => void = () => {}
  const ask = createLearnerSecretAsker(
    (options) => {
      shown.push(options)
      return new Promise<string | undefined>((resolve) => {
        answer = resolve
      })
    },
    () => ({
      token: 'token',
      cancel: (): void => {
        cancelled++
        answer(undefined)
      },
      dispose: (): void => {
        disposed++
      },
    }),
  )
  const question = {
    runId: 'r1',
    repository: 'nextjs-dashboard',
    title: 'Password',
  }
  // Act
  const typed = ask(question, new AbortController().signal)
  answer('typed-by-learner')
  const controller = new AbortController()
  const abandoned = ask(question, controller.signal)
  controller.abort()
  const alreadyAborted = await ask(question, AbortSignal.abort())
  // Assert
  assert.equal(await typed, 'typed-by-learner')
  assert.equal(await abandoned, undefined)
  assert.equal(alreadyAborted, undefined)
  assert.equal(shown.length, 2)
  assert.deepEqual(
    {
      maskedBox: shown[0]?.password,
      title: shown[0]?.title,
      ignoreFocusOut: shown[0]?.ignoreFocusOut,
    },
    {
      maskedBox: true,
      title: 'nextjs-dashboard · Password',
      ignoreFocusOut: true,
    },
  )
  assert.equal(cancelled, 1)
  assert.equal(disposed, 2)
})

// protects=a secret too short for the frame gate to verify is refused by the box itself, which stays open for a valid one; fails_when=a 3-character answer is accepted or a 4-character one is refused; no_claim=the editor's real input box (a stand-in is injected)
test('the secret box refuses an answer shorter than 4 characters and accepts 4', async () => {
  // Arrange
  const shown: { validateInput: (value: string) => string | undefined }[] = []
  const ask = createLearnerSecretAsker(
    (options) => {
      shown.push(options)
      return Promise.resolve('abcd')
    },
    () => ({ token: 'token', cancel: (): void => {}, dispose: (): void => {} }),
  )
  // Act
  await ask(
    { runId: 'r1', repository: 'nextjs-dashboard', title: 'Password' },
    new AbortController().signal,
  )
  const validate = shown[0]!.validateInput
  // Assert
  assert.equal(
    validate('abc'),
    'Codebook needs at least 4 characters to keep a typed secret out of the recording. Use a test account password of 4 or more characters.',
  )
  assert.equal(validate('abcd'), undefined)
})

// protects=the sign-in password box refuses 7 characters with its own sentence and accepts 8, while a question without a minimum keeps the 4-character rule; fails_when=a 7-character password is accepted for sign-in, 8 is refused, or the browser rule changes; no_claim=the editor's real input box (a stand-in is injected)
test('the sign-in password box refuses 7 characters and accepts 8 while the default box still refuses 3', async () => {
  // Arrange
  const shown: { validateInput: (value: string) => string | undefined }[] = []
  const ask = createLearnerSecretAsker(
    (options) => {
      shown.push(options)
      return Promise.resolve('abcdefgh')
    },
    () => ({ token: 'token', cancel: (): void => {}, dispose: (): void => {} }),
  )
  // Act
  await ask(
    {
      runId: 'r1',
      repository: 'nextjs-dashboard',
      title: 'Sign in',
      minChars: 8,
    },
    new AbortController().signal,
  )
  await ask(
    { runId: 'r1', repository: 'nextjs-dashboard', title: 'Password' },
    new AbortController().signal,
  )
  const signIn = shown[0]!.validateInput
  const browser = shown[1]!.validateInput
  // Assert
  assert.equal(
    signIn('abcdefg'),
    'Codebook needs at least 8 characters to keep a typed password out of the answers it publishes. Use a test account password of 8 or more characters.',
  )
  assert.equal(signIn('abcdefgh'), undefined)
  assert.equal(browser('abcd'), undefined)
  assert.notEqual(browser('abc'), undefined)
})
