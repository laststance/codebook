import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { launchNodeTest } from '../utils/launchNodeTest'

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
        bunExecutable: process.execPath,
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
