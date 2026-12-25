import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { startServer } from '../server'
import type { StudyRecord } from '../service'
import { readJsonPage } from '../utils/readJsonPage'
import { readStopDetail } from '../utils/readStopDetail'
import { readTestEntryDetail } from '../utils/readTestHistoryEvents'

import { createHarness } from './helpers'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'

const RUN_ID = '33333333-3333-4333-8333-333333333333'
const SOURCE_PATH = 'packages/signals/src/core/core.ts'
/** As long as the executed file of the stop measured natively in `solidjs/solid`. */
const SOURCE_TEXT = `${'  // signal\n'.repeat(8_230)}const valueChanged = true\n`
const RUNNER_PATH =
  'node_modules/.pnpm/@vitest+runner@4.1.6/node_modules/@vitest/runner/dist/chunk-artifact.js'

type StopParts = {
  adapter?: 'vitest-node' | 'bun-test'
  unattributed?: string
  facts?: { path: string; mode: 'value' | 'type'; display: string }[]
  inspections?: { path: string; mode: 'value' | 'type'; required: boolean }[]
  snapshot: ReplayDebugSnapshot
}

/** The snapshot of the measured stop: a 98 KB file, a local that is an object graph, eight frames and a stack the capture cut. */
function largeSnapshot(): ReplayDebugSnapshot {
  const members = Array.from({ length: 58 }, (_, index) => ({
    name: `_member${index}`,
    value: `{_fn: undefined, _value: ${index}, _subs: {…}, ${'_flag: 0, '.repeat(30)}…}`,
    type: 'Object',
    children: [],
  }))
  return {
    version: 1,
    frames: [
      {
        name: 'setSignal',
        line: 2_365,
        column: 3,
        source: {
          name: SOURCE_PATH,
          text: SOURCE_TEXT,
          hash: sha256(SOURCE_TEXT),
          line: 2_365,
        },
        scopes: [{ name: 'Local: setSignal', variables: [0, 1, 2, 3] }],
      },
      ...Array.from({ length: 7 }, (_, index) => ({
        name: 'runWithTimeout',
        line: 2_270 + index,
        column: 9,
        recordedLocation: { name: RUNNER_PATH, path: RUNNER_PATH },
        sourceUnavailable: 'Executed source was not verified for this frame.',
        scopes: [],
      })),
    ],
    variables: [
      { name: 'currentValue', value: '0', type: 'number', children: [] },
      { name: 'v', value: '1', type: 'number', children: [] },
      { name: 'valueChanged', value: 'true', type: 'boolean', children: [] },
      {
        name: 'el',
        value: '{_fn: undefined, …}',
        type: 'Object',
        children: members.map((_, index) => index + 4),
      },
      ...members,
    ],
    limitations: ['Call stack is truncated.'],
  }
}

/** A service holding a run paused at one recorded stop, removed again before the harness closes. */
async function serviceWithStop(context: TestContext, parts: StopParts) {
  const harness = await createHarness()
  const { service } = harness
  const source = {
    path: SOURCE_PATH,
    hash: sha256(SOURCE_TEXT),
    line: 2_365,
    column: 3,
  }
  const record = {
    id: RUN_ID,
    profile: 'node-test',
    nodePrepared: {
      descriptor: { sources: [{ path: SOURCE_PATH, text: SOURCE_TEXT }] },
      configuration: {
        adapter: parts.adapter ?? 'vitest-node',
        source,
        inspections: parts.inspections ?? [],
        additionalStops: [{ inspections: [] }],
      },
    },
    nodeStops: [
      {
        index: 0,
        source,
        frame: { id: 1, name: 'setSignal', line: 2_365, column: 3 },
        variables: [],
        facts: parts.facts ?? [],
        debuggerSnapshot: parts.snapshot,
        ...(parts.unattributed && { unattributed: parts.unattributed }),
      },
    ],
  } as unknown as StudyRecord
  service.records.set(RUN_ID, record)
  context.after(async () => {
    // The fake run has no process to stop, so it leaves the service's records before the shutdown walks them.
    service.records.delete(RUN_ID)
    await harness.close()
  })
  return {
    service,
    stopUri: service.uri(RUN_ID, 'node-stops/0'),
    directory: harness.directory,
  }
}

/** Reads a resource from its first page to its last and parses the joined content. */
async function readWhole(
  service: Parameters<typeof readResource>[0],
  uri: string,
) {
  const pages: { content: string; nextUri?: string }[] = []
  for (let next: string | undefined = uri; next; next = pages.at(-1)?.nextUri) {
    const resource = await readResource(service, next)
    if (!('text' in resource)) throw new Error(`${next} did not return JSON.`)
    pages.push(JSON.parse(resource.text))
  }
  const content = pages.map((page) => page.content).join('')
  return { pages, content, value: JSON.parse(content) }
}

// protects=the learner's wait at each stop: the chat read 29 pages of a stop whose declared facts answer the question; fails_when=the first answer spans pages, lacks a declared fact, or carries the recorded state; no_claim=how long a host's model takes for one read
test('a paused test’s stop with 118 KB of recorded state answers its declared facts in one page', async (context) => {
  // Arrange
  const { service, stopUri } = await serviceWithStop(context, {
    inspections: [
      { path: 'currentValue', mode: 'value', required: true },
      { path: 'v', mode: 'value', required: true },
      { path: 'valueChanged', mode: 'value', required: true },
    ],
    facts: [
      { path: 'currentValue', mode: 'value', display: '0' },
      { path: 'v', mode: 'value', display: '1' },
      { path: 'valueChanged', mode: 'value', display: 'true' },
    ],
    snapshot: largeSnapshot(),
  })
  // Act
  const answer = await readWhole(service, stopUri)
  // Assert
  assert.equal(answer.pages.length, 1)
  assert.ok(answer.content.length < 4_000, `${answer.content.length} bytes`)
  assert.deepEqual(answer.value, {
    index: 0,
    historical: true,
    participant: 'server',
    reason:
      'The test reached declared stop 1 of 2 and paused before the code at this position ran.',
    source: {
      path: 'packages/signals/src/core/core.ts',
      hash: sha256(SOURCE_TEXT),
      line: 2_365,
      column: 3,
      uri: `${stopUri}/source/typescript`,
    },
    frame: { name: 'setSignal', line: 2_365, column: 3 },
    facts: [
      { path: 'currentValue', mode: 'value', display: '0' },
      { path: 'v', mode: 'value', display: '1' },
      { path: 'valueChanged', mode: 'value', display: 'true' },
    ],
    unavailable: [],
    frames: [
      {
        name: 'setSignal',
        path: 'packages/signals/src/core/core.ts',
        line: 2_365,
      },
      ...[2_270, 2_271, 2_272, 2_273, 2_274, 2_275, 2_276].map((line) => ({
        name: 'runWithTimeout',
        path: 'node_modules/.pnpm/@vitest+runner@4.1.6/node_modules/@vitest/runner/dist/chunk-artifact.js',
        line,
        sourceUnavailable: 'Executed source was not verified for this frame.',
      })),
    ],
    locals: ['currentValue', 'v', 'valueChanged', 'el'],
    limitations: ['Call stack is truncated.'],
    debuggerSnapshotUri: `${stopUri}/debugger-snapshot`,
    reading:
      'Explain this stop from its facts: this answer is enough. Read debuggerSnapshotUri only for a value you need that is not among the facts, or that is cut short here ({…} or …).',
  })
})

// protects=a chat that needs a value it did not declare: the whole recorded state stays readable, and that value comes on its first pages, before the 98 KB source text; fails_when=the state loses a part, or its source text comes before its values; no_claim=the masks (nodeStopResourceMasks tests)
test('a stop’s debuggerSnapshotUri answers its whole recorded state with the values before the source text', async (context) => {
  // Arrange
  const snapshot = largeSnapshot()
  const { service, stopUri } = await serviceWithStop(context, { snapshot })
  // Act
  const state = await readWhole(service, `${stopUri}/debugger-snapshot`)
  // Assert
  assert.ok(state.content.length > 118_000, `${state.content.length} bytes`)
  assert.deepEqual(state.value.debuggerSnapshot, snapshot)
  assert.match(state.pages[0]!.content, /"name":"el"/)
  assert.ok(
    state.content.indexOf('"_member57"') < state.content.indexOf('// signal'),
  )
})

// protects=a value the chat declared and did not get: the answer says why, so the chat reads the recorded state only where that helps; fails_when=an unread inspection is left out, an optional one included, or its reason names another cause; no_claim=the debugger's own reads (inspectNodeTestVariables tests)
test('a stop’s first answer names each declared value it lacks with the reason', async (context) => {
  // Arrange
  const { service, stopUri } = await serviceWithStop(context, {
    inspections: [
      { path: 'v', mode: 'value', required: true },
      { path: 'gone', mode: 'value', required: true },
      { path: 'el', mode: 'type', required: false },
      { path: 'state.status', mode: 'value', required: true },
      { path: 'options.schema', mode: 'value', required: true },
    ],
    facts: [
      { path: 'v', mode: 'value', display: '1' },
      { path: 'state.[[Target]].status', mode: 'value', display: "'idle'" },
    ],
    snapshot: {
      version: 1,
      frames: [
        {
          name: 'setSignal',
          line: 2_365,
          column: 3,
          scopes: [{ name: 'Local', variables: [0] }],
        },
      ],
      variables: [
        { name: 'options', value: '{schema: {…}}', children: [1] },
        { name: 'schema', value: 'x'.repeat(1_025), children: [] },
      ],
      limitations: [],
    },
  })
  // Act
  const answer = await readWhole(service, stopUri)
  // Assert
  assert.deepEqual(answer.value.unavailable, [
    {
      path: 'value:gone',
      reason: 'The debugger could not read this required value at the stop.',
    },
    {
      path: 'type:el',
      reason: 'The debugger could not read this optional type at the stop.',
    },
    {
      path: 'value:state.status',
      reason:
        'Only the target of a Proxy could be read: see the fact state.[[Target]].status. The program may read another value through the Proxy.',
    },
    {
      path: 'value:options.schema',
      reason:
        'Its text is longer than 1,024 characters: read it at debuggerSnapshotUri.',
    },
  ])
})

// protects=the learner's secret in the first answer, whose names and sentences come from the recorded state: it is masked there as in the whole state, and a long text is replaced, never cut, because a cut leaves a beginning of the secret that no mask recognizes; fails_when=a frame name, a local's name or a limitation shows the secret or a part of it; no_claim=secrets of other shapes (the mask's own tests)
test('a stop’s first answer shows no part of a learner’s secret in a frame name, a local or a limitation', async (context) => {
  // Arrange
  const secret = ['correct', 'horse', 'battery'].join('-')
  const { service, stopUri } = await serviceWithStop(context, {
    snapshot: {
      version: 1,
      frames: [
        {
          name: `on ${secret}`,
          line: 1,
          column: 1,
          recordedLocation: {
            name: 'a.ts',
            path: `${'d/'.repeat(155)}${secret}/a.ts`,
          },
          scopes: [{ name: 'Local', variables: [0] }],
        },
      ],
      variables: [{ name: secret, value: '1', children: [] }],
      limitations: [`${'n'.repeat(310)}${secret}`, `Not read: ${secret}`],
    },
  })
  await service.registerLearnerSecrets([secret])
  // Act
  const answer = await readWhole(service, stopUri)
  // Assert
  assert.equal(answer.content.includes('correct'), false)
  assert.deepEqual(answer.value.frames, [
    {
      name: 'on [masked]',
      path: '(long text: see debuggerSnapshotUri)',
      line: 1,
    },
  ])
  assert.deepEqual(answer.value.locals, ['[masked]'])
  assert.deepEqual(answer.value.limitations, [
    '(long text: see debuggerSnapshotUri)',
    'Not read: [masked]',
  ])
})

// protects=a stop with more recorded names than one answer should hold: the lists stay short and say that names are missing; fails_when=a list grows with the recording, or a cut list reads as complete; no_claim=the whole state, which holds them all
test('a stop’s first answer bounds its frames, locals and limitations and says that more were recorded', async (context) => {
  // Arrange
  const { service, stopUri } = await serviceWithStop(context, {
    snapshot: {
      version: 1,
      frames: Array.from({ length: 10 }, (_, index) => ({
        name: `frame${index}`,
        line: index + 1,
        column: 1,
        scopes:
          index === 0
            ? [
                {
                  name: 'Local',
                  variables: Array.from({ length: 45 }, (_, local) => local),
                },
              ]
            : [],
      })),
      variables: Array.from({ length: 45 }, (_, index) => ({
        name: `local${index}`,
        value: '1',
        children: [],
      })),
      limitations: Array.from({ length: 9 }, (_, index) => `Note ${index}.`),
    },
  })
  // Act
  const { value } = await readWhole(service, stopUri)
  // Assert
  assert.equal(value.frames.length, 8)
  assert.equal(value.moreFrames, 2)
  assert.equal(value.locals.length, 40)
  assert.equal(value.moreLocals, 5)
  assert.equal(value.limitations.length, 8)
  assert.equal(value.moreLimitations, 1)
})

/** A snapshot of one frame without values, for a test about the rest of the answer. */
function plainSnapshot(): ReplayDebugSnapshot {
  return {
    version: 1,
    frames: [{ name: 'slugify', line: 3, column: 1, scopes: [] }],
    variables: [],
    limitations: [],
  }
}

// protects=a pause that a hook or a second test may have made: the answer says that the run paused there and why no test owns it, so the chat does not explain it as the cited test's; fails_when=the answer says that the test reached the stop, or leaves the recorded reason out; no_claim=when a run withdraws its stops (the owned run's tests)
test('a stop that Codebook attributes to no test says so with the recorded reason and not that the test reached it', async (context) => {
  // Arrange
  const { service, stopUri } = await serviceWithStop(context, {
    adapter: 'bun-test',
    unattributed:
      "Bun had entered 2 tests of test/slug.test.ts when declared stop 1 paused, so before Bun's report no stop of the run can be attributed to the cited test.",
    snapshot: plainSnapshot(),
  })
  // Act
  const { value } = await readWhole(service, stopUri)
  // Assert
  assert.equal(
    value.reason,
    "The run paused at declared stop 1 of 2 before the code at this position ran. Codebook attributes this pause to no test, so do not explain it as the cited test's.",
  )
  assert.deepEqual(value.unattributed, {
    reason:
      "Bun had entered 2 tests of test/slug.test.ts when declared stop 1 paused, so before Bun's report no stop of the run can be attributed to the cited test.",
  })
})

// protects=a saved stop whose run withdrew its stops after it was journaled, or whose report confirmed the test later: its detail says what the history says now; fails_when=the detail repeats only what the one stop was journaled with; no_claim=which steps may cite the stop (the learning save tests)
test('a saved stop’s detail follows its history’s seal on whether a test owns it', () => {
  // Arrange
  const header = nodeTestHistoryHeader('0'.repeat(64))
  const stop = {
    type: 'stop' as const,
    sequence: 1,
    elapsedMs: 5,
    index: 0,
    source: header.configuration.source,
    frame: { name: 'slugify', line: 1, column: 1 },
    facts: [],
    debuggerSnapshot: plainSnapshot(),
  }
  const seal = {
    version: 1 as const,
    studyId: header.studyId,
    entryCount: 1,
    journalBytes: 1,
    journalHash: '0'.repeat(64),
    status: 'partial' as const,
    endedAt: '2026-09-28T00:00:00.000Z',
  }
  const detailOf = (
    entry: typeof stop & { unattributed?: { reason: string } },
    unattributedStops?: { reason: string },
  ) => {
    const resource = readTestEntryDetail(
      'codebook://node-history/a_b',
      {
        header: { ...header, version: 3 },
        entries: [entry],
        seal: { ...seal, ...(unattributedStops && { unattributedStops }) },
      },
      1,
      false,
      undefined,
      readJsonPage,
    )
    assert.ok('text' in resource)
    return JSON.parse(JSON.parse(resource.text).content)
  }
  // Act
  const withdrawnLater = detailOf(stop, {
    reason: 'The title matched 2 tests.',
  })
  const confirmedLater = detailOf({
    ...stop,
    unattributed: { reason: 'Bun had entered 2 tests.' },
  })
  // Assert
  assert.deepEqual(withdrawnLater.unattributed, {
    reason: 'The title matched 2 tests.',
  })
  assert.equal('unattributed' in confirmedLater, false)
})

// protects=the first read of a stop whose declared values are all long: the page holds the position, the address of the whole state and every fact by value or by name, also when masking a short secret makes the values longer; fails_when=the answer spans pages, so the address or a fact stands where the chat does not look; no_claim=the order in which a chat reads the facts left out
test('a stop with ten facts of 1,024 characters answers in one page that names each fact it leaves out', async (context) => {
  // Arrange
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']
  const { service, stopUri } = await serviceWithStop(context, {
    facts: names.map((path) => ({
      path,
      mode: 'value',
      display: '"xyz,"'.repeat(170).padEnd(1_024, '"'),
    })),
    snapshot: largeSnapshot(),
  })
  // Act
  const plain = await readWhole(service, stopUri)
  await service.registerLearnerSecrets(['xyz,'])
  const masked = await readWhole(service, stopUri)
  // Assert
  for (const answer of [plain, masked]) {
    assert.equal(answer.pages.length, 1)
    assert.equal(
      answer.value.debuggerSnapshotUri,
      `${stopUri}/debugger-snapshot`,
    )
    assert.equal(answer.value.source.line, 2_365)
    assert.deepEqual(
      [
        ...answer.value.facts.map((fact: { path: string }) => fact.path),
        ...answer.value.factsLeftOut.map((name: string) =>
          name.slice('value:'.length),
        ),
      ].sort(),
      names,
    )
    assert.equal(answer.value.moreFrames, 8)
    assert.equal(
      answer.value.reading,
      'Explain this stop from its facts. The facts named in factsLeftOut are too long for this answer: read those you need at debuggerSnapshotUri, where they come first.',
    )
  }
  assert.ok(plain.value.facts.length > masked.value.facts.length)
})

// Protects from: a learner's secret that equals an address nobody reads, with which Codebook once measured the facts, making a stop unreadable.
test('a stop with long facts stays readable whatever address a learner’s secret looks like', async (context) => {
  // Arrange
  const { service, stopUri } = await serviceWithStop(context, {
    snapshot: plainSnapshot(),
    facts: Array.from({ length: 10 }, (_, index) => ({
      path: `field${index}`,
      mode: 'value',
      display: 'x'.repeat(1_024),
    })),
  })
  await service.registerLearnerSecrets(['codebook://measure'])
  // Act
  const { value } = await readWhole(service, stopUri)
  // Assert
  assert.ok(value.factsLeftOut.length > 0)
})

// protects=as many facts as fit: a fact is left out by the bytes it takes on the page, where a Japanese character takes three; fails_when=facts are ranked by their characters, so two ASCII facts go where the one Japanese fact would do; no_claim=which facts a chat needs
test('a stop leaves out the one fact that takes the most bytes and keeps four shorter ones with more characters', async (context) => {
  // Arrange
  const { service, stopUri } = await serviceWithStop(context, {
    facts: [
      { path: 'a', mode: 'value', display: 'a'.repeat(1_000) },
      { path: 'b', mode: 'value', display: 'b'.repeat(1_000) },
      { path: 'c', mode: 'value', display: 'c'.repeat(1_000) },
      { path: 'd', mode: 'value', display: 'd'.repeat(1_000) },
      { path: 'title', mode: 'value', display: 'あ'.repeat(960) },
    ],
    snapshot: plainSnapshot(),
  })
  // Act
  const answer = await readWhole(service, stopUri)
  // Assert
  assert.equal(answer.pages.length, 1)
  assert.deepEqual(answer.value.factsLeftOut, ['value:title'])
  assert.deepEqual(
    answer.value.facts.map((fact: { path: string }) => fact.path),
    ['a', 'b', 'c', 'd'],
  )
})

// protects=a stop whose own names are as long as a saved history allows, in three-byte characters: its first answer still is one page that names its line and where the rest stands, and a long frame name takes no fact's place; fails_when=the last form is given although it spans pages, or a fact is left out for the name of a frame; no_claim=a path longer than the schema allows
test('a stop with a 2,048-character Japanese frame name keeps its fact, and one whose whole position is that long still answers in one page', () => {
  // Arrange
  const longText = 'あ'.repeat(2_048)
  const uri = 'codebook://node-history/a_b/events/4'
  const stop = {
    sequence: 4,
    source: { path: 'src/a.ts', line: 7 },
    frame: { name: longText, line: 7, column: 1 },
    facts: [{ path: 'v', mode: 'value', display: '1' }],
    debuggerSnapshot: plainSnapshot(),
  }
  const answerOf = (entry: Parameters<typeof readStopDetail>[1]) => {
    const resource = readStopDetail(readJsonPage, entry, uri, false, undefined)
    assert.ok('text' in resource)
    const page = JSON.parse(resource.text)
    return { complete: page.complete, value: JSON.parse(page.content) }
  }
  // Act
  const longFrame = answerOf(stop)
  const longPosition = {
    ...stop,
    source: { path: longText, line: 7 },
    unattributed: { reason: longText },
    unavailable: Array.from({ length: 10 }, () => ({ path: longText })),
  }
  const bounded = answerOf(longPosition)
  // Assert
  assert.equal(longFrame.complete, true)
  assert.deepEqual(longFrame.value.facts, stop.facts)
  assert.deepEqual(longFrame.value.frame, {
    name: '(long text: see debuggerSnapshotUri)',
    line: 7,
    column: 1,
  })
  assert.equal(bounded.complete, true)
  assert.deepEqual(bounded.value, {
    debuggerSnapshotUri: `${uri}/debugger-snapshot`,
    reading:
      "This stop's own names are too long for one answer: read its facts at debuggerSnapshotUri, where they come first.",
    sequence: 4,
    source: { path: '(long text: see debuggerSnapshotUri)', line: 7 },
    frame: {
      name: '(long text: see debuggerSnapshotUri)',
      line: 7,
      column: 1,
    },
    unattributed: { reason: '(long text: see debuggerSnapshotUri)' },
    moreFacts: 1,
    moreUnavailable: 10,
    moreFrames: 1,
  })
})

// protects=the first read of a saved server, script, Rust, Swift or extension stop, whose facts are a record; fails_when=a long fact of a record is neither held nor named; no_claim=the list form of a test's facts, covered above
test('a stop whose facts are a record leaves out the longest and keeps the others', () => {
  // Arrange
  const entry = {
    sequence: 4,
    facts: { 'value:long': 'x'.repeat(7_000), 'value:id': '7' },
    debuggerSnapshot: plainSnapshot(),
  }
  // Act
  const resource = readStopDetail(
    readJsonPage,
    entry,
    'codebook://node-history/a_b/events/4',
    false,
    undefined,
  )
  assert.ok('text' in resource)
  const page = JSON.parse(resource.text)
  const answer = JSON.parse(page.content)
  // Assert
  assert.equal(page.complete, true)
  assert.deepEqual(answer.facts, { 'value:id': '7' })
  assert.deepEqual(answer.factsLeftOut, ['value:long'])
})

// protects=as many facts of a saved stop as fit: the one that makes room alone is the only one left out, however long its path is; fails_when=a record's path is counted as if it left the answer with its value, so a shorter value goes too; no_claim=the list form of a test's facts, whose entries hold their path
test('a stop whose facts are a record leaves out the longest value alone although its path is long', () => {
  // Arrange: the answer fits without the 1,024 characters, and not without the 950.
  const longPath = `value:${'order.'.repeat(24)}note`
  const entry = {
    sequence: 4,
    facts: {
      [longPath]: 'x'.repeat(1_024),
      'value:id': 'y'.repeat(950),
      ...Object.fromEntries(
        Array.from({ length: 6 }, (_, index) => [
          `value:part${index}`,
          'z'.repeat(834),
        ]),
      ),
    },
    debuggerSnapshot: plainSnapshot(),
  }
  // Act
  const resource = readStopDetail(
    readJsonPage,
    entry,
    'codebook://node-history/a_b/events/4',
    false,
    undefined,
  )
  assert.ok('text' in resource)
  const answer = JSON.parse(JSON.parse(resource.text).content)
  // Assert
  assert.deepEqual(answer.factsLeftOut, [longPath])
  assert.equal(answer.facts['value:id'].length, 950)
})

// protects=a stop whose locals the debugger did not give in time: an empty list there is a failed read, not a function without locals; fails_when=the frame's own reason is dropped; no_claim=when a capture gives up
test('a stop whose stopped frame could not be read says why it names no locals', async (context) => {
  // Arrange
  const { service, stopUri } = await serviceWithStop(context, {
    snapshot: {
      ...plainSnapshot(),
      frames: [
        {
          name: 'slugify',
          line: 3,
          column: 1,
          scopes: [],
          unavailable: 'Debugger scopes were not answered in time.',
        },
      ],
    },
  })
  // Act
  const { value } = await readWhole(service, stopUri)
  // Assert
  assert.deepEqual(value.locals, [])
  assert.deepEqual(value.localsIncomplete, [
    'Debugger scopes were not answered in time.',
  ])
})

// protects=a caller outside the repository, of which only the bare file name is recorded: it is not taken for a repository file of that name, and an unverified source is said to be one; fails_when=the bare name is given as path, or the mark is dropped; no_claim=which locations a capture records
test('a stop names a caller outside the repository by fileName with its unverified source and never as a path', async (context) => {
  // Arrange
  const { service, stopUri } = await serviceWithStop(context, {
    snapshot: {
      ...plainSnapshot(),
      frames: [
        { name: 'slugify', line: 3, column: 1, scopes: [] },
        {
          name: 'run',
          line: 9,
          column: 1,
          recordedLocation: { name: 'index.js' },
          sourceUnavailable: 'Executed source was not verified for this frame.',
          scopes: [],
        },
      ],
    },
  })
  // Act
  const { value } = await readWhole(service, stopUri)
  // Assert
  assert.deepEqual(value.frames, [
    { name: 'slugify', line: 3 },
    {
      name: 'run',
      fileName: 'index.js',
      line: 9,
      sourceUnavailable: 'Executed source was not verified for this frame.',
    },
  ])
})

/** Connects an MCP client to the service, closed again with the test. */
async function connectClient(
  context: TestContext,
  service: Parameters<typeof startServer>[0],
) {
  const endpoint = await startServer(service)
  const client = new Client({ name: 'stop-state-test', version: '1.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  context.after(async () => {
    await client.close()
    await endpoint.close()
  })
  return client
}

/** Saves a history of one stop with {@link largeSnapshot} in the service's store and returns the address of that stop. */
async function saveStop(
  service: Parameters<typeof startServer>[0],
  directory: string,
) {
  const workspaceKey = '0'.repeat(64)
  const store = new NodeTestHistoryStore(directory, workspaceKey)
  const header = nodeTestHistoryHeader(workspaceKey)
  const writer = await store.start(header)
  await writer.appendStop({
    index: 0,
    runId: 'test-run',
    sessionId: 'test-session',
    threadId: 1,
    elapsedMs: 5,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source: header.configuration.source,
    frame: { id: 1, name: 'setSignal', line: 1, column: 1 },
    variables: [],
    facts: [{ path: 'nextTheme', mode: 'value', display: 'dark' }],
    debuggerSnapshot: largeSnapshot(),
  })
  await writer.finish('partial', 'The learner stopped this run.')
  service.nodeHistoryStore = store
  return `codebook://node-history/${header.studyId}/events/1`
}

// protects=a chat that reads MCP resources itself: the address a stop's first answer names, and its later pages, answer there too, for a live and for a saved stop; fails_when=resources/read answers "Resource … not found" for an address Codebook returned; no_claim=the stop's own first address, which such a chat reads with codebook_read_resource
test('MCP resources/read answers the whole state of a live and of a saved stop with its later pages', async (context) => {
  // Arrange
  const { service, stopUri, directory } = await serviceWithStop(context, {
    snapshot: largeSnapshot(),
  })
  const savedStopUri = await saveStop(service, join(directory, '.learning'))
  const client = await connectClient(context, service)
  const contentsOf = async (uri: string) => {
    const read = await client.readResource({ uri })
    const [content] = read.contents
    assert.ok(content && 'text' in content && typeof content.text === 'string')
    return JSON.parse(content.text)
  }
  for (const uri of [stopUri, savedStopUri]) {
    // Act
    const first = await contentsOf(`${uri}/debugger-snapshot`)
    const second = await contentsOf(first.nextUri)
    // Assert
    assert.match(first.content, /"name":"currentValue"/)
    assert.equal(second.offset, first.end)
  }
})

// protects=a saved test stop read while the run knows a learner's secret: the addresses stay usable and the hash is that of the content the chat gets; fails_when=the secret is masked after the page was hashed, so the address of the whole state reads [masked]; no_claim=the masks of other resources
test('a saved test stop keeps its address and its content hash true when a learner’s secret is a word of the address', async (context) => {
  // Arrange
  const { service, directory } = await serviceWithStop(context, {
    snapshot: plainSnapshot(),
  })
  const savedStopUri = await saveStop(service, join(directory, '.learning'))
  await service.registerLearnerSecrets(['snapshot'])
  const client = await connectClient(context, service)
  // Act
  const answer = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: savedStopUri },
  })
  // Assert
  const [content] = z
    .array(z.object({ text: z.string() }))
    .parse(answer.content)
  const page = JSON.parse(content!.text)
  assert.equal(page.contentHash, sha256(page.content))
  assert.equal(
    JSON.parse(page.content).debuggerSnapshotUri,
    `${savedStopUri}/debugger-snapshot`,
  )
})
