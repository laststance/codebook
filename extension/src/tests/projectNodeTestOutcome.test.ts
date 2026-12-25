import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  projectNodeTestOutcome,
  type NodeTestHistoryState,
  type NodeTestOutcome,
  type NodeTestOutcomeInput,
} from '../utils/projectNodeTestOutcome'

/** The five results a combination can carry: none yet, a pass, a failing exit, a signal and an exit that names neither a code nor a signal (it says nothing about the test, like no result). */
const RESULTS: NodeTestOutcomeInput['result'][] = [
  undefined,
  { exitCode: 0, signal: null },
  { exitCode: 1, signal: null },
  { exitCode: null, signal: 'SIGTERM' },
  { exitCode: null, signal: null },
]
const HISTORIES: NodeTestHistoryState[] = [
  'none',
  'recording',
  'complete',
  'partial',
  'failed',
]

/** Whether a combination's run failed: an error of its own, a non-zero exit or a signal (plan version 7, Design 1). */
function ranAndFailed(input: NodeTestOutcomeInput): boolean {
  return (
    input.hasError ||
    (input.result !== undefined &&
      (input.result.signal !== null ||
        (input.result.exitCode !== null && input.result.exitCode !== 0)))
  )
}

/** Whether a combination's test completed and passed. */
function ranAndPassed(input: NodeTestOutcomeInput): boolean {
  return (
    !ranAndFailed(input) &&
    input.completed &&
    input.result?.exitCode === 0 &&
    input.result.signal === null
  )
}

const sealed = (input: NodeTestOutcomeInput): boolean =>
  input.history === 'complete' || input.history === 'partial'

/** Builds an expected outcome row. */
function expected(
  finalOutcome: NodeTestOutcome['finalOutcome'],
  recordingStatus: NodeTestOutcome['recordingStatus'],
  studyOutcome: NodeTestOutcome['studyOutcome'],
  replayAvailable: boolean,
): NodeTestOutcome {
  return {
    finalOutcome,
    recordingStatus,
    studyOutcome,
    recordedStudyOutcome: studyOutcome,
    replayAvailable,
  }
}

/** Design 1's table, written as predicates over the facts, with the passing run sealed partial added so the table is total. */
const ROWS: {
  name: string
  holds: (input: NodeTestOutcomeInput) => boolean
  outcome: NodeTestOutcome
}[] = [
  {
    name: 'preparing; no history yet',
    holds: (input) =>
      input.history === 'none' && !ranAndFailed(input) && !input.stopped,
    outcome: expected('pending', 'unavailable', 'pending', false),
  },
  {
    name: 'refused at preparation, or failed or stopped before its history existed',
    holds: (input) =>
      input.history === 'none' && (ranAndFailed(input) || input.stopped),
    outcome: expected(
      'not-demonstrated',
      'unavailable',
      'not-demonstrated',
      false,
    ),
  },
  {
    name: 'not completed, no error, not stopped',
    holds: (input) =>
      input.history === 'recording' &&
      !ranAndFailed(input) &&
      !ranAndPassed(input),
    outcome: expected('pending', 'recording', 'pending', false),
  },
  {
    name: 'completed with exit 0, no signal, no error; not yet stopped',
    holds: (input) =>
      input.history === 'recording' &&
      ranAndPassed(input) &&
      !input.stopsUnattributed,
    outcome: expected('demonstrated', 'recording', 'pending', false),
  },
  {
    name: 'the same, while the run attributes its stops to no test',
    holds: (input) =>
      input.history === 'recording' &&
      ranAndPassed(input) &&
      input.stopsUnattributed,
    outcome: expected('partial', 'recording', 'pending', false),
  },
  {
    name: 'the same, stopped and sealed',
    holds: (input) =>
      input.history === 'complete' &&
      input.entryCount > 0 &&
      ranAndPassed(input),
    outcome: expected('demonstrated', 'finalized', 'demonstrated', true),
  },
  {
    name: 'stopped before the result, no error',
    holds: (input) =>
      sealed(input) &&
      input.entryCount > 0 &&
      !ranAndFailed(input) &&
      !ranAndPassed(input),
    outcome: expected('partial', 'partial', 'partial', true),
  },
  {
    name: 'a passing run whose history sealed partial',
    holds: (input) =>
      input.history === 'partial' &&
      input.entryCount > 0 &&
      ranAndPassed(input) &&
      !input.stopsUnattributed,
    outcome: expected('demonstrated', 'partial', 'partial', true),
  },
  {
    name: 'a passing run whose history sealed partial with its stops attributed to no test',
    holds: (input) =>
      input.history === 'partial' &&
      input.entryCount > 0 &&
      ranAndPassed(input) &&
      input.stopsUnattributed,
    outcome: expected('partial', 'partial', 'partial', true),
  },
  {
    name: 'an error, a non-zero exit or a signal; not yet stopped',
    holds: (input) => input.history === 'recording' && ranAndFailed(input),
    outcome: expected(
      'not-demonstrated',
      'recording',
      'not-demonstrated',
      false,
    ),
  },
  {
    name: 'the same, stopped and sealed with at least one entry',
    holds: (input) =>
      sealed(input) && input.entryCount > 0 && ranAndFailed(input),
    outcome: expected('not-demonstrated', 'partial', 'not-demonstrated', true),
  },
  {
    name: 'sealed with no entry (the launch failed after the history began)',
    holds: (input) => sealed(input) && input.entryCount === 0,
    outcome: expected('not-demonstrated', 'partial', 'not-demonstrated', false),
  },
  {
    name: 'the seal failed after a passed test',
    holds: (input) =>
      input.history === 'failed' &&
      ranAndPassed(input) &&
      !input.stopsUnattributed,
    outcome: expected('demonstrated', 'failed', 'partial', false),
  },
  {
    name: 'the seal failed after a passed test whose stops are attributed to no test',
    holds: (input) =>
      input.history === 'failed' &&
      ranAndPassed(input) &&
      input.stopsUnattributed,
    outcome: expected('partial', 'failed', 'partial', false),
  },
  {
    name: 'the seal failed after a stop before the result',
    holds: (input) =>
      input.history === 'failed' &&
      !ranAndFailed(input) &&
      !ranAndPassed(input),
    outcome: expected('partial', 'failed', 'partial', false),
  },
  {
    name: 'the seal failed after an error, a non-zero exit or a signal',
    holds: (input) => input.history === 'failed' && ranAndFailed(input),
    outcome: expected('not-demonstrated', 'failed', 'not-demonstrated', false),
  },
]

/** Every combination of the outcome function's inputs: 5 history states × 2 entry counts × 2 completion facts × 5 results × 2 error facts × 2 stop facts × 2 attribution facts. */
function everyCombination(): NodeTestOutcomeInput[] {
  const combinations: NodeTestOutcomeInput[] = []
  for (const history of HISTORIES)
    for (const entryCount of [0, 3])
      for (const completed of [false, true])
        for (const result of RESULTS)
          for (const hasError of [false, true])
            for (const stopped of [false, true])
              for (const stopsUnattributed of [false, true])
                combinations.push({
                  history,
                  entryCount,
                  completed,
                  result,
                  hasError,
                  stopped,
                  stopsUnattributed,
                  hasStopsNotReached: false,
                })
  return combinations
}

// Value: protects=every row of Design 1's outcome table for a test run, and that each input combination lands on exactly one row, including a result with neither an exit code nor a signal, which says nothing about the test, and a passing Bun run whose stops are attributed to no test (partial in finalOutcome, /gstack-ship pass 3); fails_when=a row reads other outcomes than the table, two rows overlap, a combination falls between rows, or a result without an exit code and a signal reads as a failure; why_new=the run's outcomes were a three-way branch that stopped at partial (the service's three-way outcome branch), and pass 3 added the attribution fact, so the table counts 800 combinations; seam=none; no_claim=how the service derives the facts from its record (service tests)
test('every combination of a test run’s facts lands on exactly one row of the outcome table, with that row’s outcomes', () => {
  // Arrange
  const combinations = everyCombination()

  for (const input of combinations) {
    // Act
    const outcome = projectNodeTestOutcome(input)

    // Assert
    const matching = ROWS.filter((candidate) => candidate.holds(input))
    assert.equal(
      matching.length,
      1,
      `${JSON.stringify(input)} matches ${matching.map((candidate) => candidate.name).join(', ') || 'no row'}`,
    )
    assert.deepEqual(outcome, matching[0]!.outcome, matching[0]!.name)
  }
  assert.equal(combinations.length, 800)
})

// Value: protects=/gstack-ship pass 3 demonstrated-despite-withdrawal over the whole input space: no combination in which a run attributes its stops to no test reads demonstrated in finalOutcome, apart from a history sealed complete, which never withdraws them (its writer refuses that seal); fails_when=the outcome reads only the completion, the exit and the run's error, so a passing test whose stops no test owns reads demonstrated before its seal, after a partial seal or after a failed one; why_new=the attribution fact is new in pass 3; seam=none; no_claim=how the service reads the fact from its run (nodeTestBunReportRefusal tests)
test('a run whose stops are attributed to no test never reads demonstrated in finalOutcome unless its history sealed complete', () => {
  // Arrange
  const withdrawn = everyCombination().filter(
    (input) => input.stopsUnattributed,
  )

  // Act
  const demonstrated = withdrawn.filter(
    (input) => projectNodeTestOutcome(input).finalOutcome === 'demonstrated',
  )

  // Assert
  assert.equal(withdrawn.length, 400)
  assert.deepEqual(
    [...new Set(demonstrated.map((input) => input.history))],
    ['complete'],
  )
})

// Value: protects=that saved learning of a test run is claimed only for a passing test whose history sealed complete; fails_when=any other combination reads demonstrated in studyOutcome or recordedStudyOutcome; why_new=AC2's guard over the whole input space; seam=none; no_claim=the run resource's other fields
test('only a passing test whose history sealed complete reads demonstrated as a study', () => {
  // Arrange
  const combinations = everyCombination()

  // Act
  const demonstratedStudies = combinations.filter((input) => {
    const outcome = projectNodeTestOutcome(input)
    return (
      outcome.studyOutcome === 'demonstrated' ||
      outcome.recordedStudyOutcome === 'demonstrated'
    )
  })

  // Assert
  assert.ok(demonstratedStudies.length > 0)
  for (const input of demonstratedStudies) {
    assert.equal(input.history, 'complete')
    assert.ok(input.entryCount > 0)
    assert.ok(ranAndPassed(input), JSON.stringify(input))
  }
})

// Protects from: a passing test that ran on without a declared stop reading as if it had shown everything the question asked for.
test('a passing test that ran on without a declared stop reads partial, before its seal, after a partial one and after a failed one', () => {
  // Arrange
  const passed: Omit<NodeTestOutcomeInput, 'history'> = {
    entryCount: 3,
    completed: true,
    result: { exitCode: 0, signal: null },
    hasError: false,
    stopped: true,
    stopsUnattributed: false,
    hasStopsNotReached: true,
  }

  // Act
  const outcomes = (['recording', 'partial', 'failed'] as const).map(
    (history) => projectNodeTestOutcome({ ...passed, history }).finalOutcome,
  )

  // Assert
  assert.deepEqual(outcomes, ['partial', 'partial', 'partial'])
})
