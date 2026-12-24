import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NODE_OPTIONS_EXAMPLES } from '../nodeOptionsHelp'
import type { NodeOptionsDeclaration } from '../nodeOptionsSchema'
import { nodeScriptConfigSchema } from '../nodeScriptConfigSchemas'
import {
  nodeScriptHistoryHeaderFormatOf,
  nodeScriptHistoryHeaderSchema,
} from '../nodeScriptHistorySchemas'
import { nodeScriptStorageDescriptor } from '../nodeScriptStorageDescriptor'
import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import { nodeTestConfigSchema } from '../nodeTestConfigSchemas'
import { buildNodeScriptHistoryHeader } from '../utils/buildNodeScriptHistoryHeader'
import {
  createNodeScriptRunAsker,
  RUN_SCRIPT_LABEL,
} from '../utils/createNodeScriptRunAsker'
import { describeScriptReplayRow } from '../utils/describeNodeScriptReplay'
import { nodeOptionWords } from '../utils/nodeOptionWords'
import { nodeServerHistoryHeaderFormatOf } from '../utils/nodeServerHistoryHeaderFormat'
import {
  headerVersionAllowsUnattributedStops,
  nodeTestHistoryHeaderVersionOf,
} from '../utils/nodeTestHistoryHeaderVersion'

const SHARED = {
  version: 1,
  book: { bookId: 'start', revision: 1, nodeId: 'n', anchorIndex: 0 },
  source: { path: 'a.js', hash: 'a'.repeat(64), line: 1, column: 1 },
  inspections: [{ path: 'value', mode: 'value', required: true }],
}

/** One declaration per run that takes `nodeOptions`, with the schema that reads it. */
const RUNS = {
  server: {
    schema: nodeServerConfigSchema,
    declaration: {
      ...SHARED,
      adapter: 'node-server',
      entry: 'server.ts',
      loader: 'node',
      port: 4100,
      request: { method: 'GET', path: '/' },
    },
  },
  script: {
    schema: nodeScriptConfigSchema,
    declaration: { ...SHARED, adapter: 'node-script', entry: 'check.cjs' },
  },
  test: {
    schema: nodeTestConfigSchema,
    declaration: {
      ...SHARED,
      adapter: 'node-native',
      testFile: 'a.test.ts',
      testHash: 'a'.repeat(64),
      testTitles: ['a'],
    },
  },
} as const

/** The refusals of a declaration with the given Node options, one text per issue; empty when it is accepted. */
function refusalsOf(
  run: (typeof RUNS)[keyof typeof RUNS],
  nodeOptions: unknown,
  overrides: object = {},
): string[] {
  const parsed = run.schema.safeParse({
    ...run.declaration,
    ...overrides,
    nodeOptions,
  })
  return parsed.success
    ? []
    : parsed.error.issues.map(
        (issue) => `${issue.path.join('.')}: ${issue.message}`,
      )
}

// Protects from: a help example that the schema refuses in one of the three runs whose help shows it.
test('every declaration the help shows is accepted by a server, a script and a node --test run', () => {
  for (const [command, nodeOptions] of Object.entries(NODE_OPTIONS_EXAMPLES))
    for (const run of Object.values(RUNS))
      // Act / Assert
      assert.deepEqual(refusalsOf(run, nodeOptions), [], command)
})

// Protects from: a declaration that moves the debugger, reads a file, loads code by URL or absolute path, or hands Node a free text.
test('nodeOptions refuses every other option, URLs, absolute paths and names that are options', () => {
  // Arrange
  const refused: unknown[] = [
    {},
    { imports: [] },
    { imports: ['tsx', 'tsx'] },
    { imports: ['a', 'b', 'c', 'd', 'e'] },
    { imports: ['file:///etc/hook.mjs'] },
    { imports: ['data:text/javascript,1'] },
    { imports: ['/etc/hook.mjs'] },
    { imports: ['kit/../../hook.mjs'] },
    { imports: ['./hook.mjs?raw'] },
    { imports: ['--inspect'] },
    { conditions: ['a b'] },
    { conditions: ['--inspect'] },
    { flags: ['--inspect=0.0.0.0:9229'] },
    { flags: ['--env-file=.env'] },
    { flags: ['--watch'] },
    { require: ['./hook.cjs'] },
  ]

  for (const nodeOptions of refused)
    for (const run of Object.values(RUNS))
      // Act / Assert
      assert.notDeepEqual(
        refusalsOf(run, nodeOptions),
        [],
        JSON.stringify(nodeOptions),
      )
})

// Protects from: options of Node silently dropped on a run that Bun or Vitest starts.
test('nodeOptions is refused on a Bun server, a Bun script, a Vitest test and a Bun test', () => {
  // Arrange
  const nodeOptions = { imports: ['tsx'] }

  // Act
  const refusals = [
    refusalsOf(RUNS.server, nodeOptions, { loader: 'bun' }),
    refusalsOf(RUNS.script, nodeOptions, { loader: 'bun' }),
    refusalsOf(RUNS.test, nodeOptions, { adapter: 'vitest-node' }),
    refusalsOf(RUNS.test, nodeOptions, { adapter: 'bun-test' }),
  ]

  // Assert
  assert.deepEqual(refusals, [
    [
      'nodeOptions: expected no nodeOptions with loader "bun": they are start options of Node.',
    ],
    [
      'nodeOptions: expected no nodeOptions with loader "bun": they are start options of Node.',
    ],
    ['nodeOptions: nodeOptions is only supported with adapter "node-native".'],
    ['nodeOptions: nodeOptions is only supported with adapter "node-native".'],
  ])
})

// Protects from: a learner who confirms a script without seeing that another module runs before it.
test('the confirmation of a script names the declared Node options and says that imports run first', async () => {
  // Arrange
  const details: string[] = []
  const ask = createNodeScriptRunAsker(
    async (_message, detail) => {
      details.push(detail)
      return RUN_SCRIPT_LABEL
    },
    () => undefined,
  )
  const question = { runId: '1234567890', entry: 'a.ts', packageRoot: 'demo' }

  // Act
  await ask(
    {
      ...question,
      nodeOptions: nodeOptionWords({
        conditions: ['development'],
        imports: ['kit/node-tsx'],
      }),
    },
    new AbortController().signal,
  )
  await ask(question, new AbortController().signal)

  // Assert
  assert.match(
    details[0]!,
    /\(package folder demo, node --conditions=development --import=kit\/node-tsx\) once, under the debugger, for run 12345678\. Node runs the --import modules before it\. The script/,
  )
  assert.match(
    details[1]!,
    /\(package folder demo\) once, under the debugger, for run 12345678\. The script/,
  )
})

// Protects from: an older Codebook reading a header its strict schema calls corrupt, and from a run without the new fields changing its format.
test('saved runs that declare how Node starts take header formats of their own, and all others keep theirs', () => {
  // Arrange
  const nodeOptions: NodeOptionsDeclaration = { imports: ['kit/node-tsx'] }

  // Act
  const server = [
    nodeServerHistoryHeaderFormatOf({ entry: 'a.ts', loader: 'tsx' }),
    nodeServerHistoryHeaderFormatOf({ entry: 'a.js', loader: 'node' }),
    nodeServerHistoryHeaderFormatOf({ entry: 'a.ts', loader: 'node' }),
    nodeServerHistoryHeaderFormatOf({
      entry: 'a.js',
      loader: 'node',
      nodeOptions,
      signIn: {},
    }),
  ]
  const script = [
    nodeScriptHistoryHeaderFormatOf({ loader: 'node' }),
    nodeScriptHistoryHeaderFormatOf({ loader: 'node', argCount: 2 }),
    nodeScriptHistoryHeaderFormatOf({
      loader: 'node',
      argCount: 2,
      nodeOptions,
    }),
  ]
  const tests = [
    nodeTestHistoryHeaderVersionOf({ adapter: 'vitest-node' }),
    nodeTestHistoryHeaderVersionOf({ adapter: 'node-native' }),
    nodeTestHistoryHeaderVersionOf({ adapter: 'node-native', nodeOptions }),
  ]

  // Assert
  assert.deepEqual(server, [2, 2, 6, 7])
  assert.deepEqual(script, [1, 3, 5])
  assert.deepEqual(tests, [2, 4, 5])
  assert.deepEqual([2, 4, 5].map(headerVersionAllowsUnattributedStops), [
    false,
    true,
    true,
  ])
})

// Protects from: a script replay that shows its file and leaves out how Node started it.
test('a saved script keeps its Node options in the header and names them in its row of the library', () => {
  // Arrange
  const instanceId = '11111111-1111-4111-8111-111111111111'
  const header = nodeScriptHistoryHeaderSchema.parse(
    nodeScriptStorageDescriptor.stampHeader(
      buildNodeScriptHistoryHeader({
        workspaceKey: 'b'.repeat(64),
        instanceId,
        runId: instanceId,
        createdAtMs: 0,
        question: 'Which build does require load?',
        packageRoot: '.',
        entry: 'test-require-cjs.cjs',
        loader: 'node',
        declaredStops: [{ path: 'test-require-cjs.cjs', line: 7 }],
        sourceHashes: [],
        repositoryRevision: { revision: 'abc1234', dirty: false },
        nodeOptions: { flags: ['--no-experimental-require-module'] },
      }),
    ),
  )

  // Act
  const row = describeScriptReplayRow({
    ...nodeScriptStorageDescriptor.emptySummary(header),
    verification: 'verified',
    endKind: 'exited',
    exitCode: 0,
  })

  // Assert
  assert.equal(header.formatVersion, 5)
  assert.equal(
    row,
    'Which build does require load? · Script replay · test-require-cjs.cjs with node --no-experimental-require-module → exit code 0 · 0 of 1 stops · Partial: the capture is incomplete',
  )
})
