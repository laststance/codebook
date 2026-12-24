import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { StudyRecord } from '../service'

import { createHarness } from './helpers'

const RUN_ID = '33333333-3333-4333-8333-333333333333'
const SOURCE_PATH = 'packages/signals/src/core/core.ts'
/** As long as the executed file of the stop measured natively in `solidjs/solid`. */
const SOURCE_TEXT = `${'  // signal\n'.repeat(8_230)}const valueChanged = true\n`
const RUNNER_PATH =
  'node_modules/.pnpm/@vitest+runner@4.1.6/node_modules/@vitest/runner/dist/chunk-artifact.js'

type StopParts = {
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
      },
    ],
  } as unknown as StudyRecord
  service.records.set(RUN_ID, record)
  context.after(async () => {
    // The fake run has no process to stop, so it leaves the service's records before the shutdown walks them.
    service.records.delete(RUN_ID)
    await harness.close()
  })
  return { service, stopUri: service.uri(RUN_ID, 'node-stops/0') }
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
  assert.ok(answer.content.length < 3_600, `${answer.content.length} bytes`)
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
          recordedLocation: { name: `${'d/'.repeat(155)}${secret}/a.ts` },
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
  assert.equal(value.moreLocals, true)
  assert.equal(value.limitations.length, 8)
  assert.equal(value.moreLimitations, 1)
})
