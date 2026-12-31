import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type { DebugSession } from 'vscode'

import * as constants from '../constants'
import type * as OwnedRepositoryBreakpointModule from '../ownedRepositoryBreakpoint'

import {
  leadsOtherLettersToOneFile,
  TELLS_LETTER_CASES_APART,
} from './utils/leadsOtherLettersToOneFile'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { sourceBreakpointRequest } from './utils/sourceBreakpointRequest'

/** Supplies native API identities and explicit adapter messages without starting an editor or application; `acceptsOtherLine` is the owner's rule for a verified reply on another line. The default request is what an editor sends: a breakpoint at character 0 carries no column. @example const harness = await breakpointHarness(); const configuredStop = await breakpointHarness((line) => line === 21) */
async function breakpointHarness(
  /** The owner's rule for a verified reply on another line; without it such a reply is refused. */
  acceptsOtherLine?: (line: number) => boolean,
  /** One-based column the owned breakpoint is requested at on line 20. */
  requestedColumn = 5,
  /** Replaces the active bound the breakpoint's waits use, so a test can let a retirement time out quickly; the real bound otherwise. */
  activeTimeoutMs?: number,
  /** Path of the owned source file. */
  ownedPath = '/repo/actions.ts',
) {
  class Position {
    constructor(
      readonly line: number,
      readonly character: number,
    ) {}
  }
  class Location {
    readonly range
    constructor(
      readonly uri: { fsPath: string },
      start: Position,
    ) {
      this.range = { start }
    }
  }
  let nextId = 0
  class SourceBreakpoint {
    readonly id = String(++nextId)
    enabled = true
    constructor(public location: Location) {}
  }
  const breakpoints: SourceBreakpoint[] = []
  const module = await loadModule<typeof OwnedRepositoryBreakpointModule>(
    resolve(__dirname, '../ownedRepositoryBreakpoint.js'),
    {
      ...(activeTimeoutMs === undefined
        ? {}
        : {
            './constants': { ...constants, ACTIVE_TIMEOUT_MS: activeTimeoutMs },
          }),
      vscode: {
        Position,
        Location,
        SourceBreakpoint,
        Uri: { file: (fsPath: string) => ({ fsPath }) },
        debug: {
          breakpoints,
          addBreakpoints(values: SourceBreakpoint[]) {
            breakpoints.push(...values)
          },
          removeBreakpoints(values: SourceBreakpoint[]) {
            for (const value of values) {
              const index = breakpoints.indexOf(value)
              if (index >= 0) breakpoints.splice(index, 1)
            }
          },
        },
      },
    },
  )
  const session: DebugSession = {
    id: 'owned-server',
    name: 'server',
    type: 'pwa-node',
    workspaceFolder: undefined,
    configuration: { type: 'pwa-node', name: 'server', request: 'attach' },
    customRequest: async () => undefined,
    getDebugProtocolBreakpoint: async () => undefined,
  }
  const breakpoint = new module.OwnedRepositoryBreakpoint(
    ownedPath,
    20,
    requestedColumn,
    acceptsOtherLine,
  )
  const request = (
    sequence = 1,
    positions: { line: number; column?: number }[] = [
      { line: 2 },
      sourceBreakpointRequest({ line: 19, character: requestedColumn - 1 }),
    ],
  ): DebugProtocol.Request => ({
    seq: sequence,
    type: 'request',
    command: 'setBreakpoints',
    arguments: { source: { path: ownedPath }, breakpoints: positions },
  })
  const response = (
    sequence = 1,
    selected: DebugProtocol.Breakpoint = {
      id: 8,
      verified: false,
      reason: 'pending',
    },
  ): DebugProtocol.Response => ({
    seq: sequence + 100,
    type: 'response',
    command: 'setBreakpoints',
    request_seq: sequence,
    success: true,
    body: {
      breakpoints: [{ id: 7, verified: true, line: 2, column: 1 }, selected],
    },
  })
  return {
    breakpoint,
    session,
    request,
    response,
    signal: new AbortController().signal,
    editorBreakpoints: breakpoints,
    removeFromEditor: (value: unknown) =>
      breakpoints.splice(
        0,
        breakpoints.length,
        ...breakpoints.filter((item) => item !== value),
      ),
    OwnedBreakpointRemovedError: module.OwnedBreakpointRemovedError,
    OwnedBreakpointMovedError: module.OwnedBreakpointMovedError,
    /** The learner sets a breakpoint of their own in the file, by zero-based position. */
    setLearnerBreakpoint: (line: number, character: number): void => {
      breakpoints.push(
        new SourceBreakpoint(
          new Location({ fsPath: ownedPath }, new Position(line, character)),
        ),
      )
    },
    /** Another stop of the run in the same file, by one-based position. */
    addStop: (line: number, column: number) =>
      new module.OwnedRepositoryBreakpoint(ownedPath, line, column),
  }
}

// Value: protects=a learner whose own breakpoint stands where a stop belongs is told what to do; fails_when=the run ends with the adapter's numbers alone; seam=an editor that keeps one breakpoint for each position answers with one breakpoint less
test('a stop whose position holds a breakpoint of the learner fails with the sentence that names the position and the remedy', async () => {
  // Arrange
  const { session, response, signal, setLearnerBreakpoint, addStop } =
    await breakpointHarness()
  setLearnerBreakpoint(29, 2)
  const stop = addStop(30, 3)
  stop.onRequest(session, {
    seq: 1,
    type: 'request',
    command: 'setBreakpoints',
    arguments: {
      source: { path: '/repo/actions.ts' },
      breakpoints: [{ line: 30, column: 3 }],
    },
  })
  // Act
  stop.onResponse(session, { ...response(1), body: { breakpoints: [] } })
  // Assert
  await assert.rejects(
    stop.registered(session, signal),
    /^Error: Another breakpoint already stands at actions\.ts:30:3, and the editor keeps one breakpoint for each position\. Ask the learner to remove it in the Breakpoints view, then start again\. Selected adapter did not acknowledge/,
  )
})

test('an acknowledged lazy server breakpoint remains pending rather than claiming a loaded binding', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  // Act
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  const receipt = await breakpoint.registered(session, signal)
  // Assert
  assert.equal(
    JSON.stringify(receipt),
    '{"sessionId":"owned-server","requestSequence":1,"breakpointId":8,"status":"pending"}',
  )
  assert.equal(breakpoint.retired, false)
})

// Cycle 0045 (RT-12, NF-28): red while a request position without a column never matched a stop at column 1 ("Selected breakpoint registration is absent or ambiguous").
test('a server stop requested at column 1 registers when the editor sends its breakpoint without a column', async () => {
  // Arrange: the owned breakpoint is requested at 20:1, which the editor sends as line 20 with no column.
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness(undefined, 1)
  // Act
  breakpoint.onRequest(session, request(1, [{ line: 2 }, { line: 20 }]))
  breakpoint.onResponse(session, response())
  const receipt = await breakpoint.registered(session, signal)
  // Assert
  assert.equal(
    JSON.stringify(receipt),
    '{"sessionId":"owned-server","requestSequence":1,"breakpointId":8,"status":"pending"}',
  )
})

// protects=a stop on a whole line stays known when VS Code opens its file for the first time and asks for it at the column of the line's first character (seen in VS Code and Devin Desktop); fails_when=its registration reads as absent, so the stop cannot be set or its pause is taken for the learner's; no_claim=when an editor writes that column
test('a stop on a whole line is acknowledged when the editor asks for it at a column of that line', async () => {
  // Arrange
  const { breakpoint, session, request, response } = await breakpointHarness(
    undefined,
    1,
  )
  // Act
  breakpoint.onRequest(
    session,
    request(1, [{ line: 2 }, { line: 20, column: 3 }]),
  )
  breakpoint.onResponse(
    session,
    response(1, { id: 9, verified: true, line: 20, column: 16 }),
  )
  // Assert
  assert.equal(breakpoint.registration(session)?.status, 'bound')
  assert.equal(breakpoint.acknowledgedId(session), 9)
})
// protects=a breakpoint of the learner's on the same line is never taken for the stop; fails_when=the only position that the request names on the line, theirs, acknowledges a stop that the request leaves out; no_claim=how the editor shows two breakpoints on one line
test('a stop on a whole line does not take the learner’s breakpoint at another column for itself', async () => {
  // Arrange
  const { breakpoint, session, request, response, setLearnerBreakpoint } =
    await breakpointHarness(undefined, 1)
  setLearnerBreakpoint(19, 6)
  // Act
  breakpoint.onRequest(
    session,
    request(1, [{ line: 2 }, { line: 20, column: 7 }]),
  )
  breakpoint.onResponse(
    session,
    response(1, { id: 9, verified: true, line: 20, column: 7 }),
  )
  // Assert
  assert.equal(breakpoint.acknowledgedId(session), undefined)
})
// protects=as above, also when the editor moved the stop to another line and left only the learner's breakpoint on the stop's own; fails_when=being alone on the line is enough, whoever's breakpoint it is; no_claim=what makes an editor move one
test('a stop that was moved away does not take the learner’s breakpoint on its line for itself', async () => {
  // Arrange
  const {
    breakpoint,
    session,
    request,
    response,
    setLearnerBreakpoint,
    editorBreakpoints,
  } = await breakpointHarness(undefined, 1)
  setLearnerBreakpoint(19, 6)
  const [stop, learners] = editorBreakpoints
  stop!.location = {
    ...learners!.location,
    range: { start: { line: 30, character: 0 } },
  }
  // Act
  breakpoint.onRequest(
    session,
    request(1, [{ line: 31 }, { line: 20, column: 7 }]),
  )
  breakpoint.onResponse(
    session,
    response(1, { id: 9, verified: true, line: 20, column: 7 }),
  )
  // Assert
  assert.equal(breakpoint.acknowledgedId(session), undefined)
})
test('a registration verified at the requested position of the declared line is bound', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  // Act
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, {
      id: 8,
      verified: true,
      line: 20,
      column: 5,
      source: { path: '/repo/actions.ts' },
    }),
  )
  // Assert
  assert.equal((await breakpoint.registered(session, signal)).status, 'bound')
})

test('a registration the adapter verifies at another column of the declared line keeps its receipt as bound', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  // Act
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 20, column: 9 }),
  )
  const receipt = await breakpoint.registered(session, signal)
  // Assert
  assert.equal(
    JSON.stringify(receipt),
    '{"sessionId":"owned-server","requestSequence":1,"breakpointId":8,"status":"bound"}',
  )
})

test('a pending registration that reports another column of the declared line stays pending', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  // Act
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: false, line: 20, column: 6 }),
  )
  // Assert
  assert.equal((await breakpoint.registered(session, signal)).status, 'pending')
})

test('a registration the adapter verifies on another line blocks continuation and identifies the rejected position', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  // Act
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 21, column: 5 }),
  )
  // Assert
  await assert.rejects(breakpoint.registered(session, signal), (error) => {
    assert.match(
      String(error),
      /Selected adapter did not acknowledge the breakpoint registration/,
    )
    assert.match(String(error), /"expectedLine":20/)
    assert.match(String(error), /"selectedLine":21/)
    assert.match(String(error), /"selectedColumn":5/)
    return true
  })
})

test('failed missing duplicate and rebound adapter registrations cannot authorize application input', async () => {
  for (const selected of [
    { id: 8, verified: false, reason: 'failed' },
    { verified: false },
    { id: 7, verified: false },
    { id: 8, verified: true },
    { id: 8, verified: true, line: 21, column: 5 },
    { id: 8, verified: false, line: 21, column: 5 },
    { id: 8, verified: false, source: { path: '/repo/other.ts' } },
  ] satisfies DebugProtocol.Breakpoint[]) {
    // Arrange
    const { breakpoint, session, request, response, signal } =
      await breakpointHarness()
    // Act
    breakpoint.onRequest(session, request())
    breakpoint.onResponse(session, response(1, selected))
    // Assert
    await assert.rejects(
      breakpoint.registered(session, signal),
      /did not acknowledge/,
    )
  }
})

test('truncated and unsuccessful setBreakpoints replies cannot acknowledge a pending source stop', async () => {
  for (const kind of ['truncated', 'failed']) {
    // Arrange
    const { breakpoint, session, request, response, signal } =
        await breakpointHarness(),
      reply = response()
    if (kind === 'truncated')
      reply.body = { breakpoints: [{ id: 8, verified: false }] }
    else reply.success = false
    // Act
    breakpoint.onRequest(session, request())
    breakpoint.onResponse(session, reply)
    // Assert
    await assert.rejects(
      breakpoint.registered(session, signal),
      /did not acknowledge/,
    )
  }
})

test('a later breakpoint replacement invalidates earlier acknowledgements and ignores their delayed responses', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  assert.equal(
    (await breakpoint.registered(session, signal)).requestSequence,
    1,
  )
  // Act
  breakpoint.onRequest(session, request(2))
  breakpoint.onResponse(session, response(1))
  const cancellation = new AbortController(),
    waiting = breakpoint.registered(session, cancellation.signal)
  cancellation.abort()
  // Assert
  await assert.rejects(waiting, { name: 'AbortError' })
  breakpoint.onResponse(session, response(2))
  assert.equal(
    (await breakpoint.registered(session, signal)).requestSequence,
    2,
  )
})

test('another debugger session or source cannot acknowledge the selected registration', async () => {
  // Arrange
  const { breakpoint, session, request, response } = await breakpointHarness()
  const foreign = { ...session, id: 'foreign-server' },
    wrongSource = request()
  wrongSource.arguments.source.path = '/repo/other.ts'
  // Act
  breakpoint.onRequest(session, wrongSource)
  breakpoint.onResponse(session, response())
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(foreign, response())
  const cancellation = new AbortController(),
    waiting = breakpoint.registered(session, cancellation.signal)
  cancellation.abort()
  // Assert
  await assert.rejects(waiting, { name: 'AbortError' })
})

test('removed or ambiguous requested positions revoke earlier pending registration', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  // Act / Assert
  breakpoint.onRequest(
    session,
    request(1, [
      { line: 20, column: 5 },
      { line: 20, column: 5 },
    ]),
  )
  await assert.rejects(breakpoint.registered(session, signal), /ambiguous/)
  breakpoint.onRequest(session, request(2, [{ line: 2 }]))
  await assert.rejects(breakpoint.registered(session, signal), /absent/)
  breakpoint.onRequest(session, request(3))
  breakpoint.onResponse(session, response(3))
  breakpoint.remove()
  await assert.rejects(breakpoint.registered(session, signal), /removed/)
})

// Cycle 0045 (SM-4): red while the removal was a plain error that the run told from an adapter's refusal by comparing its text.
test('a registration read after the owned breakpoint was removed fails with the removed-breakpoint error, which the run tells from an adapter refusal by its type', async () => {
  // Arrange: one owner whose acknowledged breakpoint is removed from the editor, and one whose registration the adapter verified on another line.
  const removed = await breakpointHarness()
  removed.breakpoint.onRequest(removed.session, removed.request())
  removed.breakpoint.onResponse(removed.session, removed.response())
  removed.breakpoint.remove()
  const refused = await breakpointHarness()
  refused.breakpoint.onRequest(refused.session, refused.request())
  refused.breakpoint.onResponse(
    refused.session,
    refused.response(1, { id: 8, verified: true, line: 21, column: 5 }),
  )
  // Act
  let removal: unknown, refusal: unknown
  try {
    removed.breakpoint.registration(removed.session)
  } catch (error) {
    removal = error
  }
  try {
    refused.breakpoint.registration(refused.session)
  } catch (error) {
    refusal = error
  }
  // Assert
  assert.equal(removal instanceof removed.OwnedBreakpointRemovedError, true)
  assert.equal(
    String(removal),
    'Error: Owned breakpoint was removed before registration',
  )
  assert.match(
    String(refusal),
    /^Error: Selected adapter did not acknowledge the breakpoint registration \(requested 20:5, answered 21:5 verified\): /,
  )
  assert.equal(refusal instanceof refused.OwnedBreakpointRemovedError, false)
})

test('conditional logpoint and modified-source requests cannot qualify the frozen unconditional stop', async () => {
  for (const property of [
    'condition',
    'hitCondition',
    'logMessage',
    'sourceModified',
  ]) {
    // Arrange
    const { breakpoint, session, request, response, signal } =
        await breakpointHarness(),
      changed = request()
    if (property === 'sourceModified') changed.arguments.sourceModified = true
    else changed.arguments.breakpoints[1][property] = 'changed'
    // Act
    breakpoint.onRequest(session, changed)
    breakpoint.onResponse(session, response())
    // Assert
    await assert.rejects(
      breakpoint.registered(session, signal),
      /changed source or pause behavior/,
    )
  }
})

test('a malformed same-source replacement cannot retain an earlier valid acknowledgement', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  assert.equal(
    (await breakpoint.registered(session, signal)).requestSequence,
    1,
  )
  const malformed = request(2)
  malformed.arguments.breakpoints = 'invalid'
  // Act
  breakpoint.onRequest(session, malformed)
  breakpoint.onResponse(session, response(1))
  // Assert
  await assert.rejects(
    breakpoint.registered(session, signal),
    /Malformed breakpoint registration replacement/,
  )
})

test('an owned breakpoint the learner already removed retires without waiting for another adapter reply', async () => {
  // Arrange: the stop was acknowledged, then the learner clicked the owned gutter breakpoint away during the pause.
  const { breakpoint, session, request, response, signal, editorBreakpoints } =
    await breakpointHarness()
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  await breakpoint.registered(session, signal)
  editorBreakpoints.splice(editorBreakpoints.indexOf(breakpoint.breakpoint), 1)
  breakpoint.onRequest(session, request(2, [{ line: 2 }]))
  // Act: finishing the stop must not wait for a setBreakpoints request the editor will never send.
  await breakpoint.retire(session, AbortSignal.timeout(1_000))
  // Assert
  assert.equal(breakpoint.retired, true)
})

test('a learner-removed owned breakpoint still counts as retired only after the adapter releases it', async () => {
  // Arrange: the editor removed the breakpoint, but the adapter still reports it bound.
  const { breakpoint, session, request, response, signal, editorBreakpoints } =
    await breakpointHarness()
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  await breakpoint.registered(session, signal)
  editorBreakpoints.splice(editorBreakpoints.indexOf(breakpoint.breakpoint), 1)
  breakpoint.onRequest(session, request(2, [{ line: 2 }]))
  const stillBound: DebugSession = {
    ...session,
    getDebugProtocolBreakpoint: async () => ({ id: 8, verified: true }),
  }
  // Act / Assert
  await assert.rejects(breakpoint.retire(stillBound, AbortSignal.timeout(300)))
  assert.equal(breakpoint.retired, false)
})

test('a learner gutter breakpoint on the owned line does not block retiring the owned breakpoint', async () => {
  // Arrange: the owned stop 20:5 is acknowledged as breakpoint 8; the learner also has a line-only gutter breakpoint on line 20.
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  await breakpoint.registered(session, signal)

  // Act: after Codebook removes its breakpoint, the editor's replacement keeps only the learner's breakpoints, and the adapter no longer lists id 8.
  const retiring = breakpoint.retire(session, AbortSignal.timeout(1_000))
  breakpoint.onRequest(session, {
    seq: 2,
    type: 'request',
    command: 'setBreakpoints',
    arguments: {
      source: { path: '/repo/actions.ts' },
      breakpoints: [{ line: 2 }, { line: 20 }],
    },
  })
  breakpoint.onResponse(session, {
    seq: 102,
    type: 'response',
    command: 'setBreakpoints',
    request_seq: 2,
    success: true,
    body: {
      breakpoints: [
        { id: 7, verified: true, line: 2, column: 1 },
        { id: 9, verified: true, line: 20, column: 5 },
      ],
    },
  })
  await retiring

  // Assert
  assert.equal(breakpoint.retired, true)
})

test('a retirement reply that still lists the owned breakpoint id does not count as retirement', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  await breakpoint.registered(session, signal)

  // Act: the adapter's reply to the replacement still reports owned breakpoint 8.
  const retiring = breakpoint.retire(session, AbortSignal.timeout(1_000))
  breakpoint.onRequest(session, {
    seq: 2,
    type: 'request',
    command: 'setBreakpoints',
    arguments: {
      source: { path: '/repo/actions.ts' },
      breakpoints: [{ line: 2 }, { line: 20 }],
    },
  })
  breakpoint.onResponse(session, {
    seq: 102,
    type: 'response',
    command: 'setBreakpoints',
    request_seq: 2,
    success: true,
    body: {
      breakpoints: [
        { id: 7, verified: true, line: 2, column: 1 },
        { id: 8, verified: true, line: 20, column: 5 },
      ],
    },
  })

  // Assert
  await assert.rejects(
    retiring,
    /did not confirm retirement of the owned breakpoint/,
  )
  assert.equal(breakpoint.retired, false)
})

// Cycle 0045 (A-L2): the request half of the retirement check had no test; it compares the requested position only, because an owner the adapter never acknowledged was verified nowhere.
test('retiring an owned breakpoint the adapter never acknowledged fails at once when the replacement request still names the declared position', async () => {
  // Arrange: the adapter never answered the registration, so the owned breakpoint has no adapter id.
  const { breakpoint, session, request, signal } = await breakpointHarness()
  breakpoint.onRequest(session, request())

  // Act: the editor's replacement after the removal still holds a breakpoint on 20:5 (a learner's), and the adapter's reply lists it.
  const retiring = breakpoint.retire(session, signal)
  breakpoint.onRequest(session, request(2, [{ line: 20, column: 5 }]))
  breakpoint.onResponse(session, {
    seq: 102,
    type: 'response',
    command: 'setBreakpoints',
    request_seq: 2,
    success: true,
    body: { breakpoints: [{ verified: true, line: 20, column: 5 }] },
  })

  // Assert: the request decided it, before the adapter's reply was read.
  await assert.rejects(retiring, {
    message:
      'A breakpoint still targets the selected position; owned removal cannot retire learner breakpoints.',
  })
  assert.equal(breakpoint.retired, false)
})

test('without breakpoint ids in the adapter reply, a breakpoint left on the owned position still blocks retirement', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness()
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  await breakpoint.registered(session, signal)

  // Act: the reply cannot say which breakpoint remains on 20:5.
  const retiring = breakpoint.retire(session, AbortSignal.timeout(1_000))
  breakpoint.onRequest(session, {
    seq: 2,
    type: 'request',
    command: 'setBreakpoints',
    arguments: {
      source: { path: '/repo/actions.ts' },
      breakpoints: [{ line: 2 }, { line: 20 }],
    },
  })
  breakpoint.onResponse(session, {
    seq: 102,
    type: 'response',
    command: 'setBreakpoints',
    request_seq: 2,
    success: true,
    body: {
      breakpoints: [
        { verified: true, line: 2, column: 1 },
        { verified: true, line: 20, column: 5 },
      ],
    },
  })

  // Assert
  await assert.rejects(
    retiring,
    /did not confirm retirement of the owned breakpoint/,
  )
  assert.equal(breakpoint.retired, false)
})

// Value: protects=a configured run's server stop in a loaded module going on when the adapter verifies its breakpoint on the line the run's rule accepts, with the place kept for a deadline that must name it; fails_when=the owner refuses every verified reply on another line, or accepts it without keeping where it is; why_new=the owner had no rule and its receipt no place (Cycle 0043, ER4); seam=none
test('a registration the adapter verifies on a later line the owner’s rule accepts is bound and its receipt names where it moved', async () => {
  // Arrange: the owner declared 20:5 and its rule accepts line 21.
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness((line) => line === 21)
  // Act
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 21, column: 7 }),
  )
  const receipt = await breakpoint.registered(session, signal)
  // Assert
  assert.equal(
    JSON.stringify(receipt),
    '{"sessionId":"owned-server","requestSequence":1,"breakpointId":8,"status":"bound","movedTo":{"line":21,"column":7}}',
  )
  assert.equal(
    JSON.stringify(breakpoint.movedTo(session)),
    '{"line":21,"column":7}',
  )
})

// Value: protects=the owner's rule deciding, not the mere presence of one: a line the rule refuses still blocks the input; fails_when=any verified reply on another line is accepted once a rule exists; why_new=the rule is new (Cycle 0043, ER4); seam=none
test('a registration the adapter verifies on a line the owner’s rule refuses blocks continuation and identifies the rejected position', async () => {
  // Arrange: the rule accepts line 21 only and the adapter verifies line 22.
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness((line) => line === 21)
  // Act
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 22, column: 5 }),
  )
  // Assert
  await assert.rejects(breakpoint.registered(session, signal), (error) => {
    assert.match(
      String(error),
      /Selected adapter did not acknowledge the breakpoint registration/,
    )
    assert.match(String(error), /"expectedLine":20/)
    assert.match(String(error), /"selectedLine":22/)
    return true
  })
  assert.equal(breakpoint.movedTo(session), undefined)
})

// Value: protects=a run requesting a stop again only from a place the adapter really verified its own breakpoint at; fails_when=a reply refused for another reason (another source, a failed reason, an id two breakpoints share) still hands its line to the owner, so the run retires the breakpoint and requests it again on line numbers that are not its own; why_new=Cycle 0045 local review (runtime-1 #3: the refused place is read by the run to make a second request); seam=none
test('a refused registration names its place only when the adapter verified the owned breakpoint there, not for a reply refused for another reason', async () => {
  // Arrange: four owners whose rule accepts line 21 only; each adapter reply verifies the owned breakpoint on line 22.
  const refusedForItsPlace = await breakpointHarness((line) => line === 21),
    inAnotherSource = await breakpointHarness((line) => line === 21),
    failedByTheAdapter = await breakpointHarness((line) => line === 21),
    sharingAnId = await breakpointHarness((line) => line === 21)
  // Act
  refusedForItsPlace.breakpoint.onRequest(
    refusedForItsPlace.session,
    refusedForItsPlace.request(),
  )
  refusedForItsPlace.breakpoint.onResponse(
    refusedForItsPlace.session,
    refusedForItsPlace.response(1, {
      id: 8,
      verified: true,
      line: 22,
      column: 5,
    }),
  )
  inAnotherSource.breakpoint.onRequest(
    inAnotherSource.session,
    inAnotherSource.request(),
  )
  inAnotherSource.breakpoint.onResponse(
    inAnotherSource.session,
    inAnotherSource.response(1, {
      id: 8,
      verified: true,
      line: 22,
      column: 5,
      source: { path: '/repo/other.ts' },
    }),
  )
  failedByTheAdapter.breakpoint.onRequest(
    failedByTheAdapter.session,
    failedByTheAdapter.request(),
  )
  failedByTheAdapter.breakpoint.onResponse(
    failedByTheAdapter.session,
    failedByTheAdapter.response(1, {
      id: 8,
      verified: true,
      line: 22,
      column: 5,
      reason: 'failed',
    }),
  )
  sharingAnId.breakpoint.onRequest(sharingAnId.session, sharingAnId.request())
  sharingAnId.breakpoint.onResponse(
    sharingAnId.session,
    sharingAnId.response(1, { id: 7, verified: true, line: 22, column: 5 }),
  )
  // Assert: every registration is refused; only the first one names a place.
  for (const refused of [
    refusedForItsPlace,
    inAnotherSource,
    failedByTheAdapter,
    sharingAnId,
  ])
    await assert.rejects(
      refused.breakpoint.registered(refused.session, refused.signal),
      /Selected adapter did not acknowledge the breakpoint registration/,
    )
  assert.equal(
    JSON.stringify(
      refusedForItsPlace.breakpoint.refusedPlace(refusedForItsPlace.session),
    ),
    '{"line":22,"column":5}',
  )
  assert.equal(
    inAnotherSource.breakpoint.refusedPlace(inAnotherSource.session),
    undefined,
  )
  assert.equal(
    failedByTheAdapter.breakpoint.refusedPlace(failedByTheAdapter.session),
    undefined,
  )
  assert.equal(
    sharingAnId.breakpoint.refusedPlace(sharingAnId.session),
    undefined,
  )
})

// Value: protects=a receipt keeping its shape for every acknowledgement that did not move the breakpoint, and a reply that names no column being accepted without a place nobody could report; fails_when=a same-line or pending acknowledgement gains a movedTo key, or a later line without a column is refused or given an incomplete place; why_new=the receipt's place is new (Cycle 0043, ER4); seam=none
test('a registration on the declared line, a pending one and a later line without a column carry no moved place', async () => {
  const receipts: string[] = []
  for (const selected of [
    { id: 8, verified: true, line: 20, column: 12 },
    { id: 8, verified: false, reason: 'pending' },
    { id: 8, verified: true, line: 21 },
  ] satisfies DebugProtocol.Breakpoint[]) {
    // Arrange
    const { breakpoint, session, request, response, signal } =
      await breakpointHarness((line) => line === 21)
    // Act
    breakpoint.onRequest(session, request())
    breakpoint.onResponse(session, response(1, selected))
    receipts.push(JSON.stringify(await breakpoint.registered(session, signal)))
    // Assert
    assert.equal(breakpoint.movedTo(session), undefined)
  }
  assert.deepEqual(receipts, [
    '{"sessionId":"owned-server","requestSequence":1,"breakpointId":8,"status":"bound"}',
    '{"sessionId":"owned-server","requestSequence":1,"breakpointId":8,"status":"pending"}',
    '{"sessionId":"owned-server","requestSequence":1,"breakpointId":8,"status":"bound"}',
  ])
})

// Value: protects=application input staying blocked while the adapter has not verified the breakpoint and names a line other than the declared one, also when the owner's rule would accept that line once verified; fails_when=the rule is asked for an unverified reply, so a breakpoint nobody verified is taken as registered on the later line; why_new=the unverified replies on another line are tested for an owner without a rule, and every reply to an owner with a rule is verified or names no line; seam=none
test('a pending registration that names a later line the owner’s rule accepts still blocks continuation and identifies the rejected position', async () => {
  // Arrange: the owner declared 20:5, its rule accepts line 21 and the adapter has not verified the breakpoint it reports at 21:7.
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness((line) => line === 21)
  // Act
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, {
      id: 8,
      verified: false,
      reason: 'pending',
      line: 21,
      column: 7,
    }),
  )
  // Assert
  await assert.rejects(breakpoint.registered(session, signal), {
    message:
      'Selected adapter did not acknowledge the breakpoint registration (requested 20:5, answered 21:7 unverified): {"responseSuccess":true,"responseCount":2,"expectedCount":2,"expectedLine":20,"expectedColumn":5,"selectedId":8,"selectedVerified":false,"selectedReason":"pending","selectedLine":21,"selectedColumn":7,"selectedSourceMatches":null}',
  })
  assert.equal(breakpoint.movedTo(session), undefined)
})

// Value: protects=a deadline never naming a bound place the adapter no longer has the breakpoint at, after the editor replaced the file's breakpoints; fails_when=the moved place is kept beside the registration instead of in its current acknowledgement, so it outlives a replacement or a later acknowledgement on the declared line; why_new=the moved place is read only right after the acknowledgement that set it, and the replacement tests read the receipt of an owner without a rule; seam=none
test('a breakpoint replacement after a moved acknowledgement clears the moved place, and a new acknowledgement on the declared line leaves none', async () => {
  // Arrange: the owner declared 20:5, its rule accepts line 21 and the adapter verified the breakpoint at 21:7.
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness((line) => line === 21)
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 21, column: 7 }),
  )
  const placeBeforeReplacement = JSON.stringify(breakpoint.movedTo(session))
  // Act: the editor replaces the file's breakpoints, a delayed copy of the first reply arrives, and the adapter then verifies the owned breakpoint on its declared line.
  breakpoint.onRequest(session, request(2))
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 21, column: 7 }),
  )
  const placeWhileUnacknowledged = breakpoint.movedTo(session)
  breakpoint.onResponse(
    session,
    response(2, { id: 8, verified: true, line: 20, column: 5 }),
  )
  const receipt = await breakpoint.registered(session, signal)
  // Assert
  assert.equal(placeBeforeReplacement, '{"line":21,"column":7}')
  assert.equal(placeWhileUnacknowledged, undefined)
  assert.equal(
    JSON.stringify(receipt),
    '{"sessionId":"owned-server","requestSequence":2,"breakpointId":8,"status":"bound"}',
  )
  assert.equal(breakpoint.movedTo(session), undefined)
})

// Value: protects=a moved owned breakpoint still listed by a retirement reply without ids keeping retirement unconfirmed; fails_when=the fallback compares only the declared position 20:5 and counts the breakpoint left at its moved place 21:7 as retired; why_new=Cycle 0043 R5; seam=none
test('without breakpoint ids in the adapter reply, a breakpoint left on the place the owned one moved to still blocks retirement', async () => {
  // Arrange: the owner declared 20:5, its rule accepts line 21 and the adapter verified the breakpoint at 21:7.
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness((line) => line === 21)
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 21, column: 7 }),
  )
  await breakpoint.registered(session, signal)
  // Act: the reply cannot say which breakpoint remains on 21:7.
  const retiring = breakpoint.retire(session, AbortSignal.timeout(1_000))
  breakpoint.onRequest(session, request(2, [{ line: 2 }]))
  breakpoint.onResponse(session, {
    seq: 102,
    type: 'response',
    command: 'setBreakpoints',
    request_seq: 2,
    success: true,
    body: {
      breakpoints: [
        { verified: true, line: 2, column: 1 },
        { verified: true, line: 21, column: 7 },
      ],
    },
  })
  // Assert
  await assert.rejects(
    retiring,
    /did not confirm retirement of the owned breakpoint/,
  )
  assert.equal(breakpoint.retired, false)
})

// Value: protects=a deadline never naming a moved place of a registration that later failed; fails_when=movedTo reads the receipt's place without the registration's failure; why_new=Cycle 0043 R14 (removing the failure check left every test green); seam=none
test('a moved acknowledgement followed by a failed duplicate reply for the same registration leaves no moved or verified place', async () => {
  // Arrange: the adapter verified the owned breakpoint at 21:7, which the owner's rule accepts.
  const { breakpoint, session, request, response } = await breakpointHarness(
    (line) => line === 21,
  )
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 21, column: 7 }),
  )
  const placeBeforeFailure = JSON.stringify(breakpoint.movedTo(session))
  // Act: a duplicate reply to the same request is unsuccessful.
  breakpoint.onResponse(session, { ...response(1), success: false })
  // Assert
  assert.equal(placeBeforeFailure, '{"line":21,"column":7}')
  assert.equal(breakpoint.movedTo(session), undefined)
  assert.equal(breakpoint.verifiedPlace(session), undefined)
})

// Value: protects=a pending server stop learning where the adapter bound it when its module loads, so its deadline can name that place and a pause is compared with it; fails_when=the adapter's DAP breakpoint event is ignored and the place stays unknown; why_new=Cycle 0043 R8/O1 (only a setBreakpoints reply gave a place); why_changed=F299: since D16 a stop is captured only in its own statement at the column the debugger binds, so the refusal says the stop is captured only in its own statement, not at its declared position; seam=none
test('a pending registration that the adapter later reports verified on a later line the owner’s rule accepts gains that moved place, and one on a refused line does not', async () => {
  // Arrange: the owner declared 20:5 and its rule accepts line 21; the registration is pending.
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness((line) => line === 21)
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  // Act
  breakpoint.onEvent(session, {
    seq: 200,
    type: 'event',
    event: 'breakpoint',
    body: {
      reason: 'changed',
      breakpoint: { id: 8, verified: true, line: 30, column: 1 },
    },
  })
  const placeAfterRefusedLine = breakpoint.movedTo(session)
  breakpoint.onEvent(session, {
    seq: 201,
    type: 'event',
    event: 'breakpoint',
    body: {
      reason: 'changed',
      breakpoint: { id: 8, verified: true, line: 21, column: 7 },
    },
  })
  const receipt = await breakpoint.registered(session, signal)
  // Assert
  assert.equal(placeAfterRefusedLine, undefined)
  assert.equal(
    JSON.stringify(breakpoint.movedTo(session)),
    '{"line":21,"column":7}',
  )
  assert.equal(
    JSON.stringify(receipt),
    '{"sessionId":"owned-server","requestSequence":1,"breakpointId":8,"status":"bound","movedTo":{"line":21,"column":7}}',
  )
})

// Cycle 0045 (X7-A.1): red while an event that named a refused place was ignored, so the earlier receipt still authorized the input for a stop that could not be captured.
test('a registration the adapter later reports verified on a line the owner’s rule refuses no longer authorizes input, and does again once the adapter reports an accepted place', async () => {
  // Arrange: the owner requested 20:5 and its rule accepts line 21; the registration is acknowledged as pending.
  const { breakpoint, session, request, response, OwnedBreakpointMovedError } =
    await breakpointHarness((line) => line === 21)
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  // Act: the adapter reports the breakpoint verified at 30:1, and afterwards at 21:7.
  breakpoint.onEvent(session, {
    seq: 200,
    type: 'event',
    event: 'breakpoint',
    body: {
      reason: 'changed',
      breakpoint: { id: 8, verified: true, line: 30, column: 1 },
    },
  })
  let refusal: unknown
  try {
    breakpoint.registration(session)
  } catch (error) {
    refusal = error
  }
  const verifiedWhileRefused = breakpoint.verifiedPlace(session)
  breakpoint.onEvent(session, {
    seq: 201,
    type: 'event',
    event: 'breakpoint',
    body: {
      reason: 'changed',
      breakpoint: { id: 8, verified: true, line: 21, column: 7 },
    },
  })
  const receipt = breakpoint.registration(session)
  // Assert
  assert.equal(
    String(refusal),
    'Error: Selected adapter moved the acknowledged breakpoint to 30:1 (requested 20:5), a place its owner does not accept',
  )
  assert.equal(
    refusal instanceof OwnedBreakpointMovedError
      ? JSON.stringify(refusal.place)
      : 'another error',
    '{"line":30,"column":1}',
  )
  assert.equal(verifiedWhileRefused, undefined)
  assert.equal(
    JSON.stringify(receipt),
    '{"sessionId":"owned-server","requestSequence":1,"breakpointId":8,"status":"bound","movedTo":{"line":21,"column":7}}',
  )
})

// Cycle 0046 (row 76): the adapter's own report keeps the column the editor drops from the binding of a breakpoint requested at column 1; red while only an accepted place could be read, so a refused place had no column to word its refusal with.
test('the place the adapter last reported for the owned breakpoint is read with its column while pending, accepted and refused', async () => {
  // Arrange: the owner requested 20:5 and its rule accepts line 21; the registration is acknowledged as pending.
  const { breakpoint, session, request, response } = await breakpointHarness(
    (line) => line === 21,
  )
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  const news = (line: number, column: number) => ({
    seq: 200 + line,
    type: 'event' as const,
    event: 'breakpoint',
    body: {
      reason: 'changed',
      breakpoint: { id: 8, verified: true, line, column },
    },
  })
  // Act: the adapter reports the breakpoint verified at 21:7, which the owner accepts, and then at 30:3, which it refuses.
  const whilePending = breakpoint.reportedPlace(session)
  breakpoint.onEvent(session, news(21, 7))
  const whenAccepted = breakpoint.reportedPlace(session)
  breakpoint.onEvent(session, news(30, 3))
  const whenRefused = breakpoint.reportedPlace(session)
  // Assert
  assert.equal(
    JSON.stringify([whilePending ?? null, whenAccepted, whenRefused]),
    '[null,{"line":21,"column":7},{"line":30,"column":3}]',
  )
})

// Cycle 0046 (row 130): what a binding without any column means: another line is another place, the requested line names no other column.
test('the read of a pending breakpoint requested at column 1 refuses a binding without any column on another line, naming that line, and none on its requested line', async () => {
  // Arrange: the owner requested 20:1; the registration is pending and the adapter reported no place with a column.
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness(undefined, 1)
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(session, response())
  const readWhenAnswered = async (line: number): Promise<string> => {
    session.getDebugProtocolBreakpoint = async () => ({
      id: 8,
      verified: true,
      line,
    })
    return breakpoint.assertBoundAsDeclared(session, signal).then(
      () => 'bound as declared',
      (error: unknown) => String(error),
    )
  }
  // Act
  const answers = [await readWhenAnswered(22), await readWhenAnswered(20)]
  // Assert
  assert.deepEqual(answers, [
    'Error: Declared breakpoint 20:1 is bound on line 22; this stop is captured only in its own statement, so declare a statement of line 22 or another statement.',
    'bound as declared',
  ])
})

// Value: protects=the adapter's place stands in for an editor that answers nothing only under the acknowledged id the run read before it asked the editor; fails_when=a re-registration acknowledged under another id meanwhile lends its place to the old id, so the run binds an id the adapter never reported there; why_new=Cycle 0095 ship review (Codex outside voice and structured review) of the C94-L1 stand-in; seam=none; no_claim=VS Code's own re-registration timing (explicit adapter messages stand in)
test('the adapter place that stands in at a pause belongs to the acknowledged id the run holds, not to a re-registration acknowledged under another id', async () => {
  // Arrange: the adapter acknowledged the owned breakpoint as id 8 at its requested place 20:5.
  const { breakpoint, session, request, response } = await breakpointHarness()
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 20, column: 5 }),
  )
  const placeForFirstId = breakpoint.adapterVerifiedPlace(session, 8)
  // Act: the editor re-registers the file and the adapter acknowledges the breakpoint as id 9.
  breakpoint.onRequest(session, request(2))
  breakpoint.onResponse(
    session,
    response(2, { id: 9, verified: true, line: 20, column: 5 }),
  )
  // Assert
  assert.equal(JSON.stringify(placeForFirstId), '{"line":20,"column":5}')
  assert.equal(breakpoint.adapterVerifiedPlace(session, 8), undefined)
  assert.equal(
    JSON.stringify(breakpoint.adapterVerifiedPlace(session, 9)),
    '{"line":20,"column":5}',
  )
})

// Value: protects=a place the adapter withdrew (unverified news, a reloaded script) does not stand in again when the owner's changed rule takes an earlier refused place, only after the adapter's new verified news; fails_when=retakeRefusedPlace clears the withdrawal, so a place the adapter no longer verifies stands in for an editor that answers nothing; why_new=Cycle 0095 ship review (Codex outside voice) of the C94-L1 stand-in; seam=none; no_claim=js-debug's real reload and break-location order (explicit adapter messages stand in)
test('a place the adapter withdrew stays withdrawn for the pause stand-in when the owner’s changed rule takes a refused place again', async () => {
  // Arrange: the owner requested 20:5 and accepts line 21; the adapter verified 20:5, then reported 30:1 (refused), then withdrew the breakpoint.
  let acceptedLine = 21
  const { breakpoint, session, request, response } = await breakpointHarness(
    (line) => line === acceptedLine,
  )
  breakpoint.onRequest(session, request())
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 20, column: 5 }),
  )
  breakpoint.onEvent(session, {
    seq: 200,
    type: 'event',
    event: 'breakpoint',
    body: {
      reason: 'changed',
      breakpoint: { id: 8, verified: true, line: 30, column: 1 },
    },
  })
  breakpoint.onEvent(session, {
    seq: 201,
    type: 'event',
    event: 'breakpoint',
    body: { reason: 'changed', breakpoint: { id: 8, verified: false } },
  })
  // Act: the owner's rule now accepts line 30, and the run takes the refused place again.
  acceptedLine = 30
  const retaken = breakpoint.retakeRefusedPlace(session)
  // Assert
  assert.equal(retaken, true)
  assert.equal(
    JSON.stringify(breakpoint.verifiedPlace(session)),
    '{"line":30,"column":1}',
  )
  assert.equal(breakpoint.adapterVerifiedPlace(session, 8), undefined)
})

// protects=F2's located cause (Cycle 0136 E-F2): the page answers a server stop's registration at a place the stop refuses, and still pauses under that id, so the breakpoint knows the id of a refused answer, keeps it after the next registration, and knows none from a reply that does not identify the breakpoint; fails_when=a refused or replaced answer leaves the id unknown and a page pause under it ends the run; no_claim=js-debug's own ids
test('a breakpoint knows every id a session answered for it, also refused and replaced ones, and none from a reply that does not identify it', async () => {
  // Arrange: the first reply verifies the owned breakpoint at line 40, a place it refuses; the second gives it id 7, which the same reply also gives the breakpoint at line 2, so it identifies nothing.
  const { breakpoint, session, request, response } = await breakpointHarness()
  // Act
  breakpoint.onRequest(session, request(1))
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 40, column: 1 }),
  )
  breakpoint.onRequest(session, request(2))
  breakpoint.onResponse(
    session,
    response(2, { id: 7, verified: true, line: 20, column: 5 }),
  )
  // Assert
  assert.equal(breakpoint.acknowledgedId(session), undefined)
  assert.equal(breakpoint.wasAnsweredWith(session, 8), true)
  assert.equal(breakpoint.wasAnsweredWith(session, 7), false)
  assert.equal(
    JSON.stringify(breakpoint.registrationStates()),
    '[{"sessionId":"owned-server","state":"refused","answeredIds":[8]}]',
  )
})

// protects=Cycle 0136 review (hosted CodeRabbit, PR 343): the editor sends every change of a file's breakpoints as a new request, and the page's adapter can answer an earlier request only after a later one was sent; the breakpoint still knows the id that late answer gives it, read at its index in that earlier request, while the later registration keeps awaiting its own answer; fails_when=the late answer is ignored (a page pause under its id then ends the run as an unowned page stop once no answer is awaited), it is read at the later request's index, or it acknowledges, refuses or ends the wait of the later registration; no_claim=js-debug's own order of answers; the later request lists the breakpoint at another index, as when a breakpoint was added above it
test('a breakpoint knows the id an answer to an earlier registration gives it when that answer arrives after a later registration, which still awaits its own answer', async () => {
  // Arrange: request 1 lists the owned breakpoint second; request 2, sent before request 1 is answered, lists it third, after a breakpoint added above it.
  const { breakpoint, session, request, response } = await breakpointHarness()
  breakpoint.onRequest(session, request(1))
  breakpoint.onRequest(
    session,
    request(2, [
      { line: 2 },
      { line: 10 },
      sourceBreakpointRequest({ line: 19, character: 4 }),
    ]),
  )
  // Act: the answer to request 1 arrives.
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 20, column: 5 }),
  )
  // Assert
  assert.equal(breakpoint.wasAnsweredWith(session, 8), true)
  assert.equal(breakpoint.wasAnsweredWith(session, 7), false)
  assert.equal(breakpoint.acknowledgedId(session), undefined)
  assert.equal(breakpoint.awaitsAnswer(session), true)
})

// protects=D19 under the late-answer rule: an answer to an earlier registration that arrives after the breakpoint was removed gives it no id, since an id of a removed breakpoint may hit another owner's stop at the same place; fails_when=the late answer's id is kept after the removal; no_claim=js-debug's own order of answers
test('an answer to an earlier registration that arrives after the breakpoint was removed gives it no id', async () => {
  // Arrange
  const { breakpoint, session, request, response } = await breakpointHarness()
  breakpoint.onRequest(session, request(1))
  breakpoint.onRequest(session, request(2))
  breakpoint.remove()
  // Act
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 20, column: 5 }),
  )
  // Assert
  assert.equal(breakpoint.wasAnsweredWith(session, 8), false)
})

// protects=an answer to an earlier request that named the owned position with a condition is not this breakpoint's: that request's breakpoint pauses on its own terms (a learner's conditional breakpoint at the same place); fails_when=the late answer's id is kept, so a page pause at that conditional breakpoint would be resumed as the stop's copy; no_claim=js-debug's own order of answers
test('an answer to an earlier registration that named the owned position with a condition gives the breakpoint no id', async () => {
  // Arrange: request 1 names the owned position with a condition; request 2, sent before request 1 is answered, names it plainly.
  const { breakpoint, session, request, response } = await breakpointHarness()
  const conditional = request(1)
  conditional.arguments.breakpoints[1].condition = 'mode === "dark"'
  breakpoint.onRequest(session, conditional)
  breakpoint.onRequest(session, request(2))
  // Act
  breakpoint.onResponse(
    session,
    response(1, { id: 8, verified: true, line: 20, column: 5 }),
  )
  // Assert
  assert.equal(breakpoint.wasAnsweredWith(session, 8), false)
})

// protects=E-F2's diagnosis: a retirement whose removal the adapter never answers fails naming that step, so a native failure says whether the adapter, the editor's list or the editor's report of the adapter breakpoint held it; fails_when=the timeout says only that it timed out; no_claim=the bound is shortened to 300 ms for the test (the product waits 20 s)
test('a retirement whose removal the adapter never answers fails naming the step it waited at', async () => {
  // Arrange
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness(undefined, 5, 300)
  breakpoint.onRequest(session, request(1))
  breakpoint.onResponse(
    session,
    response(1, {
      id: 8,
      verified: true,
      line: 20,
      column: 5,
      source: { path: '/repo/actions.ts' },
    }),
  )
  // Act
  const retirement = breakpoint.retire(session, signal)
  breakpoint.onRequest(session, request(2, [{ line: 2 }]))
  // Assert
  await assert.rejects(retirement, {
    message:
      'Timed out waiting for confirmed owned breakpoint retirement (the adapter had not answered the removal request; the editor no longer listed the breakpoint; its adapter breakpoint was not read)',
  })
})

/** Reports the adapter's verified 20:5 binding for the owned breakpoint, as every test below starts. */
function verifyOwned(
  harness: Awaited<ReturnType<typeof breakpointHarness>>,
): void {
  harness.breakpoint.onRequest(harness.session, harness.request())
  harness.breakpoint.onResponse(
    harness.session,
    harness.response(1, { id: 8, verified: true, line: 20, column: 5 }),
  )
}

/** Sends one adapter `breakpoint` event for the owned id 8. */
function sendNews(
  harness: Awaited<ReturnType<typeof breakpointHarness>>,
  reason: string,
  body: Record<string, unknown>,
): void {
  harness.breakpoint.onEvent(harness.session, {
    seq: 300,
    type: 'event',
    event: 'breakpoint',
    body: { reason, breakpoint: { id: 8, ...body } },
  })
}

// Value: protects=a Bun pause at an unknown column never being taken as Codebook's after the adapter withdrew the binding and only a line came back; fails_when=the column of the withdrawn 20:5 binding is used again for a line-only report; no_claim=the column of a fresh column-bearing report
test('a binding restored with a line alone no longer claims the column it had before it was withdrawn', async () => {
  // Arrange
  const harness = await breakpointHarness()
  verifyOwned(harness)
  sendNews(harness, 'removed', { verified: true, line: 20, column: 5 })
  // Act
  sendNews(harness, 'changed', { verified: true, line: 20 })
  // Assert
  assert.equal(
    JSON.stringify(harness.breakpoint.boundPlace(harness.session)),
    '{"line":20}',
  )
})

// Value: protects=a Bun request not being sent for a declared stop the learner removed or disabled in the editor; fails_when=the cached adapter registration is read as the bound place after the editor dropped or disabled the breakpoint; no_claim=the adapter's later removal news
test('a declared stop the learner removed or disabled in the editor has no bound place', async () => {
  // Arrange
  const removed = await breakpointHarness()
  verifyOwned(removed)
  const disabled = await breakpointHarness()
  verifyOwned(disabled)
  const beforeEdit = JSON.stringify(
    removed.breakpoint.boundPlace(removed.session),
  )
  // Act
  removed.removeFromEditor(removed.editorBreakpoints[0])
  for (const editorBreakpoint of disabled.editorBreakpoints)
    editorBreakpoint.enabled = false
  // Assert
  assert.equal(beforeEdit, '{"line":20,"column":5}')
  assert.equal(removed.breakpoint.boundPlace(removed.session), undefined)
  assert.equal(disabled.breakpoint.boundPlace(disabled.session), undefined)
})

// Value: protects=a symlinked workspace keeping its owned binding when the adapter spells the same file by its real path, while news for another file still withdraws it; fails_when=news naming the same file through another spelling withdraws the binding, or news naming a different file keeps it; no_claim=case folding on Linux
test('news naming the same file through a symlinked folder keeps the binding and news naming another file withdraws it', async () => {
  // Arrange
  const root = mkdtempSync(join(tmpdir(), 'owned-bp-'))
  mkdirSync(join(root, 'real'))
  writeFileSync(join(root, 'real', 'actions.ts'), '')
  writeFileSync(join(root, 'real', 'other.ts'), '')
  symlinkSync(join(root, 'real'), join(root, 'link'))
  const harness = await breakpointHarness(
    undefined,
    5,
    undefined,
    join(root, 'link', 'actions.ts'),
  )
  verifyOwned(harness)
  // Act
  sendNews(harness, 'changed', {
    verified: true,
    line: 20,
    column: 5,
    source: { path: join(root, 'real', 'actions.ts') },
  })
  const afterSameFile = JSON.stringify(
    harness.breakpoint.boundPlace(harness.session),
  )
  sendNews(harness, 'changed', {
    verified: true,
    line: 20,
    column: 5,
    source: { path: join(root, 'real', 'other.ts') },
  })
  // Assert
  assert.equal(afterSameFile, '{"line":20,"column":5}')
  assert.equal(harness.breakpoint.boundPlace(harness.session), undefined)
})

// Protects from: a stop that waits for its registration without end, because the editor sends the file under the name js-debug announced last, in other letters than the breakpoint was added under (a page that loads src/App.tsx and src/app.tsx).
test('a registration sent and answered under the same file in another letter case is the owned one', async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const folder = mkdtempSync(join(tmpdir(), 'codebook-letters-'))
  context.after(() => removeTestFolder(folder))
  writeFileSync(join(folder, 'app.ts'), '')
  const { breakpoint, session, request, response, signal } =
    await breakpointHarness(undefined, 5, undefined, join(folder, 'app.ts'))
  const sent = request()
  sent.arguments.source.path = join(folder, 'App.ts')
  // Act
  breakpoint.onRequest(session, sent)
  breakpoint.onResponse(
    session,
    response(1, {
      id: 8,
      verified: true,
      line: 20,
      column: 5,
      source: { path: join(folder, 'App.ts') },
    }),
  )
  const receipt = await breakpoint.registered(session, signal)
  // Assert
  assert.equal(receipt.status, 'bound')
})
