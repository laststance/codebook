import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Cdp } from '../runtimeSupport/cdp'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { causeRootsFor } from '../utils/causeRootsFor'
import {
  launchNodeTest,
  type NodeTestOutputEvent,
} from '../utils/launchNodeTest'

import { removeTestFolder } from './utils/removeTestFolder'

/** A stand-in for `bun test`: it opens an inspector on a port of its own choosing, announces it as the test bootstrap does, and prints the folder it runs in and the hold token it was given. */
const STAND_IN_BUN = [
  "const inspector = require('node:inspector')",
  "inspector.open(0, '127.0.0.1')",
  'process.stderr.write(`Debugger listening on ${inspector.url()}\\n`)',
  'process.stdout.write(JSON.stringify({ cwd: process.cwd(), token: process.env.CODEBOOK_BUN_TEST_HOLD ?? null }) + "\\n")',
  'setInterval(() => {}, 1000)',
  '',
].join('\n')

/** The hold token the launch hands the stand-in. */
const HOLD_ID = '0f3c'.repeat(8)

// protects=the launch of a bun-test run: it starts the sealed program and arguments (the learner's Bun, never the editor's Node) in the package's working folder, hands the test bootstrap the run's hold token in the process's environment, accepts the inspector port the bootstrap chose (Bun's bootstrap binds a free port itself), and journals the runner, the folder and the Bun release without the token; fails_when=the Bun command runs under Node or in the Vitest root, the token is missing from the environment (the bootstrap then holds nothing, and the run waits for a hold that never comes), a Vitest-style reserved port refuses Bun's own port as foreign, or the token reaches the journal; no_claim=Bun itself (the real-Bun tests launch it), and the Vitest launch (launchNodeTest.test.ts)
test('a bun-test launch starts its program in the working folder with the hold token, accepts the announced port and journals no token', async (t) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-test-command-')),
  )
  t.after(() => removeTestFolder(root))
  const workingFolder = join(root, 'packages', 'app')
  await mkdir(workingFolder, { recursive: true })
  const program = join(root, 'stand-in-bun.cjs')
  await writeFile(program, STAND_IN_BUN)
  const journal: Array<{ type: string; detail: unknown }> = []

  // Act
  const owned = await launchNodeTest(
    {
      runner: 'bun-test',
      workingFolder,
      execution: {
        runner: 'bun-test',
        workingFolder: 'packages/app',
        workingFolderHasBunfig: false,
        bunVersion: '1.4.5',
      },
      program: process.execPath,
      args: [program],
      holdToken: HOLD_ID,
    },
    '/editor/has/no/node/here',
    (type, detail) => journal.push({ type, detail }),
  )
  t.after(() => owned.close())
  const endpoint = await owned.inspectorEndpoint(AbortSignal.timeout(10_000))
  const printed = await waitUntil(
    () => /\{"cwd":.*\}/.exec(owned.output())?.[0],
    'the stand-in to print its folder and token',
    10_000,
  )

  // Assert
  assert.match(endpoint, /^ws:\/\/127\.0\.0\.1:[1-9]\d*\/[a-f\d-]{36}$/)
  assert.deepEqual(JSON.parse(printed), {
    cwd: workingFolder,
    token: HOLD_ID,
  })
  assert.deepEqual(journal[0], {
    type: 'node-test.started',
    detail: {
      pid: owned.pid,
      program: process.execPath,
      args: [program],
      cwd: workingFolder,
      runner: 'bun-test',
      workingFolder: 'packages/app',
      bunVersion: '1.4.5',
      secretEnvironmentInherited: false,
    },
  })
  assert.equal(JSON.stringify(journal).includes(HOLD_ID), false)
})

// Value: protects=a bun-test test's output that prints the checkout path across two writes, as Bun's stack trace of a failed assertion does, is published (each event) and kept (the result's output) with the path as <workspace>; fails_when=the Bun launch drops its private roots, so the absolute checkout path reaches the history and the chat, or a root split over two chunks leaks its start; why_new=Codex structured P1: launchNodeTest never passed roots to its capture; seam=none; no_claim=Bun's own stack format (a Node stand-in prints the line)
test('a bun-test test that prints its checkout path across two writes publishes and keeps it as <workspace>', async (t) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-test-private-root-')),
  )
  t.after(() => removeTestFolder(root))
  const workingFolder = join(root, 'packages', 'app')
  await mkdir(workingFolder, { recursive: true })
  const program = join(root, 'stand-in-bun.cjs')
  await writeFile(
    program,
    [
      "const place = process.cwd() + '/test/slug.test.ts:10:31'",
      "process.stderr.write('      at <anonymous> (' + place.slice(0, 8))",
      "setTimeout(() => process.stderr.write(place.slice(8) + ')\\n'), 100)",
      '',
    ].join('\n'),
  )
  const launch = {
    runner: 'bun-test' as const,
    workingFolder,
    execution: {
      runner: 'bun-test' as const,
      workingFolder: 'packages/app',
      workingFolderHasBunfig: false,
      bunVersion: '1.4.5',
    },
    program: process.execPath,
    args: [program],
    holdToken: HOLD_ID,
    privateRoots: causeRootsFor([], root),
  }
  const published: NodeTestOutputEvent[] = []
  const owned = await launchNodeTest(
    launch,
    '/editor/has/no/node/here',
    () => undefined,
    (event) => {
      published.push(event)
    },
  )
  t.after(() => owned.close())

  // Act
  const result = await owned.result(AbortSignal.timeout(10_000))

  // Assert
  assert.equal(
    published.map((event) => event.text).join(''),
    '      at <anonymous> (<workspace>/packages/app/test/slug.test.ts:10:31)\n',
  )
  assert.equal(
    result.output,
    '      at <anonymous> (<workspace>/packages/app/test/slug.test.ts:10:31)\n',
  )
})

// Value: protects=a bun-test test's inspector lines (Bun's own `Debugger listening on ws://…` and the test bootstrap's repeat of it) reach no published event and no kept output, while the attach still reads the endpoint; fails_when=the live debugger's address is published or kept, or leaving the lines out also hides the announcement from the attach; why_new=outside voice High: the bootstrap's line reached the history and the chat; seam=none; no_claim=Bun itself (a Node stand-in announces as the bootstrap does)
test('a bun-test test’s inspector lines reach no output event and no kept output, while the attach still reads its endpoint', async (t) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-test-inspector-lines-')),
  )
  t.after(() => removeTestFolder(root))
  const program = join(root, 'stand-in-bun.cjs')
  await writeFile(
    program,
    [
      "const inspector = require('node:inspector')",
      "inspector.open(0, '127.0.0.1')",
      'process.stderr.write(`Debugger listening on ${inspector.url()}\\n`)',
      'inspector.waitForDebugger()',
      "process.stderr.write('error: expect(received).toBe(expected)\\n')",
      "process.stdout.write('(fail) slug > keeps the separator it is given\\n')",
      '',
    ].join('\n'),
  )
  const launch = {
    runner: 'bun-test' as const,
    workingFolder: root,
    execution: {
      runner: 'bun-test' as const,
      workingFolder: '.',
      workingFolderHasBunfig: false,
      bunVersion: '1.4.5',
    },
    program: process.execPath,
    args: [program],
    holdToken: HOLD_ID,
  }
  const published: NodeTestOutputEvent[] = []
  const owned = await launchNodeTest(
    launch,
    '/editor/has/no/node/here',
    () => undefined,
    (event) => {
      published.push(event)
    },
  )
  t.after(() => owned.close())
  let debuggerClient: Cdp | undefined
  t.after(() => debuggerClient?.close())

  // Act
  const endpoint = await owned.inspectorEndpoint(AbortSignal.timeout(10_000))
  debuggerClient = await Cdp.connect(endpoint, () => undefined)
  await debuggerClient.request('Runtime.runIfWaitingForDebugger', undefined)
  await waitUntil(
    () =>
      published.some(
        (event) =>
          event.text === '(fail) slug > keeps the separator it is given\n',
      ),
    'the test output printed after the attach',
    10_000,
  )
  // Node waits at its exit until the debugger disconnects.
  debuggerClient.close()
  const result = await owned.result(AbortSignal.timeout(10_000))

  // Assert
  assert.match(endpoint, /^ws:\/\/127\.0\.0\.1:[1-9]\d*\/[a-f\d-]{36}$/)
  assert.equal(
    published
      .filter((event) => event.channel === 'stderr')
      .map((event) => event.text)
      .join(''),
    'error: expect(received).toBe(expected)\n',
  )
  assert.equal(
    published
      .filter((event) => event.channel === 'stdout')
      .map((event) => event.text)
      .join(''),
    '(fail) slug > keeps the separator it is given\n',
  )
  assert.deepEqual(result.output.split('\n').sort(), [
    '',
    '(fail) slug > keeps the separator it is given',
    'error: expect(received).toBe(expected)',
  ])
})
