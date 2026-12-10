import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import type { Protocol } from 'devtools-protocol'

import {
  inspectConfiguredValues,
  requiredInspectionFailureMessage,
} from '../utils/inspectConfiguredValues'

/**
 * Evaluates on a scripted paused frame as V8 answers `Debugger.evaluateOnCallFrame`: a value comes back by value, and a thrown error comes back in `exceptionDetails` with its class and message (`ReferenceError: revenue is not defined`).
 * @param frame - The bindings the paused frame holds.
 * @returns The evaluator {@link inspectConfiguredValues} calls.
 */
function pausedFrame(
  frame: Record<string, unknown>,
): (
  parameters: Protocol.Debugger.EvaluateOnCallFrameRequest,
) => Promise<Protocol.Debugger.EvaluateOnCallFrameResponse> {
  return async (parameters) => {
    try {
      const value: unknown = runInNewContext(parameters.expression, {
        ...frame,
      })
      return { result: { type: typeof value, value } }
    } catch (error) {
      // The error comes from another context, so its shape is read, not its class.
      const thrown =
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        'message' in error
          ? { className: String(error.name), message: String(error.message) }
          : { className: 'Error', message: String(error) }
      return {
        result: { type: 'undefined' },
        exceptionDetails: {
          exceptionId: 1,
          text: 'Uncaught',
          lineNumber: 0,
          columnNumber: 0,
          exception: {
            type: 'object',
            subtype: 'error',
            className: thrown.className,
            description: `${thrown.className}: ${thrown.message}`,
          },
        },
      }
    }
  }
}

/**
 * Words the failure a run gives when one required value inspection is unavailable at a paused frame, as {@link ConfiguredBrowserRun} does: the inspection is read on the frame, then the failure is worded from the lists the read gave, with no self-declared-binding hint.
 * @param frame - The bindings the paused frame holds.
 * @param path - The required value inspection's path.
 * @returns The failure message.
 */
async function requiredValueFailureAt(
  frame: Record<string, unknown>,
  path: string,
): Promise<string> {
  const missing = { mode: 'value', path }
  const facts = await inspectConfiguredValues(
    pausedFrame(frame),
    'paused-frame',
    [{ mode: 'value', path, required: true }],
    () => {},
  )
  return requiredInspectionFailureMessage(
    missing,
    facts.sideEffectRefused ?? [],
    '',
    facts.notDefinedInFrame ?? [],
  )
}

// Value: protects=a chat whose required value is a name the paused frame does not define (V8's `ReferenceError: revenue is not defined`), as at a stop inside a callback whose code does not use that outer name, learning why the run failed and what to require instead (Issue 429, criterion 2 and review-round finding of ocr1; Devin Local run 6f290e55 required value:revenue.length inside the revenue.map callback); fails_when=the failure for an undefined name ends after "readable." or words the callback sentence differently from the inspection rule; no_claim=that the stop is inside a callback (the sentence follows V8's answer, not a callback detection) and V8's real scope pruning: the scripted frame holds only the callback's month, and the native check observes the real frame
test('a required value whose name the paused frame does not define fails saying what a stop inside a callback reads and what to require instead', async () => {
  // Arrange: the frame holds the callback's month and no revenue, so reading revenue.length throws V8's undeclared-name error.
  const frame = { month: { revenue: 2_000 } }

  // Act
  const message = await requiredValueFailureAt(frame, 'revenue.length')

  // Assert
  assert.equal(
    message,
    "Required inspection value:revenue.length is unavailable; captured facts remain readable. A stop inside a callback (a function passed to map, forEach or then, or an event handler) reads that callback's parameters, the bindings its own body declares and those names of the enclosing functions that the callback's own code uses; an outer name the callback does not use can be unavailable there, so require a name the callback uses, declare the outer value optional (required: false), or declare a stop on a line of the enclosing function for it.",
  )
})

// Value: protects=a chat whose required value is in scope but holds no bounded primitive (NaN, which the read answers without an exception) reading the plain unavailability text, not a callback-scope cause the debugger's answer rules out (review-round finding of ocr1); fails_when=the callback sentence follows the plain text for a name the frame holds; no_claim=BigInt, Symbol and over-long strings, which the same expression answers the same way, and the wording of a cause Codebook could name for an unbounded value (none is added)
test('a required value that is in scope but not a bounded primitive keeps the plain unavailability text without the callback sentence', async () => {
  // Arrange: amount is in scope and NaN, so the read answers no bounded primitive and throws nothing.
  const frame = { amount: Number.NaN }

  // Act
  const message = await requiredValueFailureAt(frame, 'amount')

  // Assert
  assert.equal(
    message,
    'Required inspection value:amount is unavailable; captured facts remain readable.',
  )
})

// Value: protects=a chat whose required member read throws a TypeError on a name the frame holds (user is null) reading the plain unavailability text, not a callback-scope cause (review-round finding of ocr1); fails_when=the callback sentence follows the plain text for a TypeError; no_claim=other errors than the TypeError, and a binding read before its initialization, whose ReferenceError has another message
test('a required member read that throws a TypeError on a name the frame holds keeps the plain unavailability text without the callback sentence', async () => {
  // Arrange: user is in scope and null, so reading user.email throws a TypeError.
  const frame = { user: null }

  // Act
  const message = await requiredValueFailureAt(frame, 'user.email')

  // Assert
  assert.equal(
    message,
    'Required inspection value:user.email is unavailable; captured facts remain readable.',
  )
})

// Value: protects=a chat whose required value is a binding read before its declaration ran (V8's ReferenceError "Cannot access 'total' from debugger", which says no name is undefined) reading the plain unavailability text, not the callback-scope cause; fails_when=every ReferenceError, not only V8's "<first name> is not defined", is listed as not defined in the frame, so the callback sentence names a cause the debugger's answer rules out; why_new=the TypeError case above keeps a ReferenceError of another message out of its claim, and no other test words a failure from such a ReferenceError; seam=none; no_claim=V8's wording in Chrome: the answer is scripted as the V8 of Node 24.23.0 gave it for a function-scope const read at a stop before its line (probed in Cycle 0171 ship Step 7)
test('a required value read before its declaration ran keeps the plain unavailability text without the callback sentence', async () => {
  // Arrange: total is declared later in the paused function, so reading it throws V8's ReferenceError for a binding whose declaration has not run, which names no undefined name.
  const frame = {
    get total(): never {
      throw new ReferenceError("Cannot access 'total' from debugger")
    },
  }

  // Act
  const message = await requiredValueFailureAt(frame, 'total')

  // Assert
  assert.equal(
    message,
    'Required inspection value:total is unavailable; captured facts remain readable.',
  )
})

// Value: protects=a chat whose required value is a getter the debugger refused as a possible side effect keeping the getter text that names that cause (regression check, Issue 429 criterion 2); fails_when=the getter text changes or gains the callback-scope sentence, which names a cause that is not the stop's; no_claim=the real V8 refusal, which the native check observes
test('a required getter the debugger refused as a possible side effect keeps the getter text without the callback sentence', () => {
  // Arrange
  const missing = { mode: 'value', path: 'response.status' }

  // Act
  const message = requiredInspectionFailureMessage(
    missing,
    ['value:response.status'],
    '',
    [],
  )

  // Assert
  assert.equal(
    message,
    "Required inspection value:response.status is unavailable: Codebook reads values without side effects, and reading it runs a getter (an accessor property, such as a fetch Response's status or a Map's size), which the debugger refused. Declare it as an optional inspection (required: false) or choose a value the code holds in a variable or a plain property, then start one new run; the getter's value can be read in the native debugger state of this observation. Captured facts remain readable.",
  )
})

// Value: protects=a chat whose required value is a binding the stop's own line declares keeping the hint that names that line as the cause, also when the read lists that name as not defined in the paused frame (regression check, Issue 429 criterion 2); fails_when=the hinted text changes or gains the callback-scope sentence after the hint, or the callback sentence replaces the hint for a name the read lists as not defined; why_new=the other cases here and the run-level hint tests of configuredRuntime.test.ts list no name as not defined beside a hint (their value is oversized), so which of the two causes wins was unpinned; seam=none; no_claim=how the hint itself is worded for other declarations, which selfDeclaredInspectionHint's tests cover, and V8's answer in Chrome: the V8 of Node 24.23.0 answers a let the paused line declares inside a block as not defined (probed in Cycle 0171 ship Step 7)
// Extended by Cycle 0171 ship Step 7: the same hint when the read lists nextTheme as not defined in the paused frame, as V8 answers a block-scoped binding the stop's own line declares.
test('a required value the stop’s own line declares keeps the self-declared-binding hint without the callback sentence', () => {
  // Arrange: V8 can answer a let that the stop's own line declares inside a block as not defined (`ReferenceError: nextTheme is not defined`), so the read can list it beside the hint.
  const missing = { mode: 'value', path: 'nextTheme' }
  const hint =
    ' Line 1 declares nextTheme, so it has no value yet when the debugger pauses before that line runs; a stop that requires nextTheme must be on a line after line 1, so declare it on a later line within a citation that covers that line, or require a value that already exists before line 1.'

  // Act
  const message = requiredInspectionFailureMessage(missing, [], hint, [])
  const messageWithNameNotDefined = requiredInspectionFailureMessage(
    missing,
    [],
    hint,
    ['value:nextTheme'],
  )

  // Assert
  assert.equal(
    message,
    'Required inspection value:nextTheme is unavailable; captured facts remain readable. Line 1 declares nextTheme, so it has no value yet when the debugger pauses before that line runs; a stop that requires nextTheme must be on a line after line 1, so declare it on a later line within a citation that covers that line, or require a value that already exists before line 1.',
  )
  assert.equal(
    messageWithNameNotDefined,
    'Required inspection value:nextTheme is unavailable; captured facts remain readable. Line 1 declares nextTheme, so it has no value yet when the debugger pauses before that line runs; a stop that requires nextTheme must be on a line after line 1, so declare it on a later line within a citation that covers that line, or require a value that already exists before line 1.',
  )
})
