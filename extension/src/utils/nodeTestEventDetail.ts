import {
  BUN_TEST_WINDOW_REASON_LIMIT_CHARS,
  NODE_TEST_FINAL_CONTINUE_REASON_LIMIT_CHARS,
} from '../constants'
import type { NodeNativeTestWindowPhase } from '../nodeTestNativeConstants'

import {
  boundedText,
  type EventFields,
  integerField,
} from './eventFieldReaders'
import { testStopNotesOf } from './testStopNotesOf'

/** The most characters of one output entry a test run keeps, in its events and in its history. */
const OUTPUT_TEXT_LIMIT_CHARS = 4_096
/** The most characters of a debugger's error an event keeps. */
const ERROR_TEXT_LIMIT_CHARS = 1_024
/** The most characters of a repository path an event keeps. */
const PATH_LIMIT_CHARS = 512
/** The most characters of a debugger's stop reason an event keeps. */
const STOP_REASON_LIMIT_CHARS = 128
/** The most variable names of one stop an event lists. */
const VARIABLE_NAMES_LIMIT = 64

/** Allowed `phase` values for `node-test.stop-outside-test` emitted by {@link OwnedNodeTestRun} for a runner whose process Codebook follows: Node's own, Jest or Mocha. */
const NODE_NATIVE_TEST_WINDOW_PHASES: readonly NodeNativeTestWindowPhase[] = [
  'outside',
  'hook',
  'beforeEach',
  'afterEach',
  'test',
]

/** Reads a field that is a text, cut to its limit. @returns The text, or what stands for a field that is none. @example textField(undefined, 128, 'stopped') // => 'stopped' */
function textField<Fallback>(
  value: unknown,
  limit: number,
  fallback: Fallback,
): string | Fallback {
  return typeof value === 'string' ? value.slice(0, limit) : fallback
}

/** Reads the text of a test's output entry, cut to what one entry keeps; called for the run's events and by {@link StudyService} for its history. @example outputTextOf({ text: 'ok' }) // => 'ok' */
export function outputTextOf(input: EventFields): string {
  return textField(input.text, OUTPUT_TEXT_LIMIT_CHARS, '')
}

/**
 * Gives the bounded reason of a run event that names one only sometimes: `node-test.stop-outside-test` says why a pause that ran while the cited test ran did not count.
 * @param reason - Raw `reason` of the event's detail.
 * @returns `{ reason }` for a text, or `{}` when the event names none.
 * @example reasonField(undefined) // => {}
 */
function reasonField(
  reason: unknown,
): { reason: string } | Record<string, never> {
  const text = boundedText(reason, BUN_TEST_WINDOW_REASON_LIMIT_CHARS)
  return text === null ? {} : { reason: text }
}

/**
 * Extracts a validated `phase` property for `node-test.stop-outside-test` run events when present.
 * @param phase - Raw `phase` value emitted by {@link OwnedNodeTestRun}.
 * @returns
 * - `{ phase }` when `phase` matches a valid {@link NodeNativeTestWindowPhase}
 * - `{}` when omitted or not a recognized phase
 * @example
 * nodeNativeTestPhaseField('beforeEach') // => { phase: 'beforeEach' }
 * nodeNativeTestPhaseField(undefined)    // => {}
 */
function nodeNativeTestPhaseField(
  phase: unknown,
): { phase: NodeNativeTestWindowPhase } | Record<string, never> {
  const matchedPhase = NODE_NATIVE_TEST_WINDOW_PHASES.find(
    (knownPhase) => knownPhase === phase,
  )
  return matchedPhase !== undefined ? { phase: matchedPhase } : {}
}

/**
 * Gives the detail of a run event about the time limits of a test runner.
 * @param input - Its raw detail.
 * @returns
 * - `{ released }`: how many call limits of a Vitest 3 worker the run ended at a pause
 * - `{ reason }`: why it could not, or why pauses count towards the test's own timeout
 * @example timeLimitFields({ reason: 'bun:test imported before the bootstrap' }) // => { reason: 'bun:test imported before the bootstrap' }
 */
function timeLimitFields(input: EventFields): EventFields {
  return typeof input.released === 'number'
    ? { released: input.released }
    : { reason: boundedText(input.reason, BUN_TEST_WINDOW_REASON_LIMIT_CHARS) }
}

/** What each `node-test.*` event publishes, field by field: native adapter events can contain host paths and process identities, so only learning evidence leaves the run. One row per type; every type without one reads `{ omitted: true }`. */
const NODE_TEST_EVENT_FIELDS: ReadonlyMap<
  string,
  (input: EventFields, sanitize: (text: string) => string) => EventFields
> = new Map<
  string,
  (input: EventFields, sanitize: (text: string) => string) => EventFields
>([
  [
    'node-test.output',
    (input) => ({
      sequence: input.sequence,
      elapsedMs: input.elapsedMs,
      channel: input.channel,
      text: outputTextOf(input),
    }),
  ],
  [
    'node-test.source-stopped',
    (input) => ({
      index: input.index,
      path: input.path,
      line: input.line,
      column: input.column,
      // Only a stop that the debugger put on a later line of its statement names the line it was declared on.
      ...(input.declaredLine === undefined
        ? {}
        : { declaredLine: input.declaredLine }),
      variableNames: Array.isArray(input.variableNames)
        ? input.variableNames.slice(0, VARIABLE_NAMES_LIMIT)
        : [],
      // Only a stop that counts by its timing names it, with the sentence the chat tells the learner.
      ...testStopNotesOf(
        input.attribution === 'timing' ? { attribution: 'timing' } : {},
      ),
    }),
  ],
  [
    'node-test.result',
    (input) => ({
      exitCode: input.exitCode,
      signal: input.signal,
      // A Bun run's failed verdict beside its exit code 0, so the events list never reads it as a pass.
      ...(input.reportStatus === 'failed' ? { reportStatus: 'failed' } : {}),
    }),
  ],
  [
    'node-test.debugger-error',
    (input) => ({
      message: textField(
        input.message,
        ERROR_TEXT_LIMIT_CHARS,
        'Debugger error.',
      ),
    }),
  ],
  [
    'node-test.dap-stopped',
    (input) => ({
      reason: textField(input.reason, STOP_REASON_LIMIT_CHARS, 'stopped'),
    }),
  ],
  ['node-test.output-surface-ready', () => ({ ready: true })],
  ['node-test.output-surface-closed', () => ({ closed: true })],
  [
    'node-test.started',
    (input) => ({
      started: true,
      // Root-relative, as the manifest names them: no host path leaves the journal.
      vitestRoot: textField(input.vitestRoot, Infinity, undefined),
      rootClaim: textField(input.rootClaim, Infinity, undefined),
    }),
  ],
  ['node-test.closed', () => ({ closed: true })],
  ['node-test.session-started', () => ({ attached: true })],
  ['node-test.session-terminated', () => ({ terminated: true })],
  ['node-test.worker-verified', () => ({ verified: true })],
  [
    'node-test.breakpoint-ack',
    (input) => ({
      status: input.status === 'bound' ? 'bound' : 'pending',
      elapsedMs: input.elapsedMs,
    }),
  ],
  ['node-test.entry-continued', (input) => ({ elapsedMs: input.elapsedMs })],
  [
    'node-test.frame-checked',
    (input) => ({
      index: input.index,
      requestedLine: input.requestedLine,
      requestedColumn: input.requestedColumn,
      observedLine: integerField(input.observedLine),
      observedColumn: integerField(input.observedColumn),
      sameSource: input.sameSource === true,
      exact: input.exact === true,
      elapsedMs: input.elapsedMs,
    }),
  ],
  [
    'node-test.snapshot-started',
    (input) => ({ index: input.index, elapsedMs: input.elapsedMs }),
  ],
  [
    'node-test.pause-refreshed',
    (input) => ({ line: input.line, column: input.column }),
  ],
  [
    // A pause Codebook did not make holds the test until the learner continues it; the agent reads where.
    'node-test.learner-paused',
    (input) => ({
      index: input.index,
      path: textField(input.path, PATH_LIMIT_CHARS, null),
      line: integerField(input.line),
      column: integerField(input.column),
      reason: textField(input.reason, STOP_REASON_LIMIT_CHARS, 'paused'),
    }),
  ],
  [
    // A pause at a declared stop outside the cited test: which stop, how many tests the runner had entered, whether Codebook resumed it or left it to the learner, and (for every runner but Bun's) the execution phase.
    'node-test.stop-outside-test',
    (input) => ({
      index: input.index,
      testsEntered: integerField(input.testsEntered),
      resumed: input.resumed === true,
      ...nodeNativeTestPhaseField(input.phase),
      ...reasonField(input.reason),
    }),
  ],
  [
    // A Bun pause whose test window could not be read counts as before; the agent reads why.
    'node-test.test-window-unconfirmed',
    (input) => ({
      index: input.index,
      reason: boundedText(input.reason, BUN_TEST_WINDOW_REASON_LIMIT_CHARS),
    }),
  ],
  [
    // A final Continue the debugger refused once the test process had ended, which the run took for an accepted one: the debugger's words, private roots replaced, and when they came.
    'node-test.final-continue-refused',
    (input, sanitize) => ({
      reason: boundedText(
        typeof input.reason === 'string' ? sanitize(input.reason) : undefined,
        NODE_TEST_FINAL_CONTINUE_REASON_LIMIT_CHARS,
      ),
      elapsedMs: input.elapsedMs,
    }),
  ],
  ['node-test.worker-call-deadlines', timeLimitFields],
  ['node-test.own-timeouts-count-pauses', timeLimitFields],
])

/**
 * Reduces an event of a test run to what its journal publishes; called by {@link createNodeTestJournal} for every event.
 * @param type - The event's type.
 * @param input - Its raw detail.
 * @param sanitize - Replaces the private roots of a text (the service's {@link StudyService.sanitizedCause}).
 * @returns The published fields; `{ omitted: true }` for a type nothing is published of.
 * @example nodeTestEventDetail('node-test.closed', {}, (text) => text) // => { closed: true }
 */
export function nodeTestEventDetail(
  type: string,
  input: EventFields,
  sanitize: (text: string) => string,
): EventFields {
  return (
    NODE_TEST_EVENT_FIELDS.get(type)?.(input, sanitize) ?? { omitted: true }
  )
}
