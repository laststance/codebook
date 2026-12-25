import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { StudyError } from '../errors'
import type { NodeOptionsDeclaration } from '../nodeOptionsSchema'
import {
  nodeServerConfigSchema,
  type NodeServerConfiguration,
} from '../nodeServerConfigSchemas'
import { nodeTestConfigSchema } from '../nodeTestConfigSchemas'
import { NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE } from '../nodeTestNativeConstants'
import { createOwnedNodeServerRun } from '../ownedNodeServerRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { buildNodeTestEnvironment } from '../utils/buildNodeTestEnvironment'
import {
  journaledLaunchOf,
  launchCommandOf,
} from '../utils/nodeServerLaunchCommand'
import { planNodeNativeTestExecution } from '../utils/planNodeNativeTestExecution'
import { prepareNodeNativeTestLaunch } from '../utils/prepareNodeNativeTestLaunch'
import { resolveNodeServerLaunch } from '../utils/resolveNodeServerLaunch'
import { verifyNodeNativeTestResult } from '../utils/verifyNodeNativeTestResult'

import { freeLoopbackPort } from './utils/freeLoopbackPort'
import {
  realNodeServerDependencies,
  untilView,
} from './utils/realNodeServerDependencies'
import { removeTestFolder } from './utils/removeTestFolder'

const executeFile = promisify(execFile)

const BOOK = { bookId: 'start', revision: 1, nodeId: 'n', anchorIndex: 0 }

/**
 * A TypeScript loader in the checkout, as `remix/node-tsx` and `@swc-node/register/esm-register` are for their projects: it makes Node load `.tsx`, which its own type stripping refuses.
 */
const LOADER = `import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const extension: string = '.tsx'
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(extension)) return nextLoad(url, context)
    const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'))
    return { format: 'module', shortCircuit: true, source }
  },
})
`

/**
 * Writes a repository of a test into a new folder, which the test removes.
 * @param context - The test.
 * @param files - The files by repository path.
 * @returns The repository's real root.
 * @example await createRepository(context, { 'server.ts': 'export {}' })
 */
async function createRepository(
  context: TestContext,
  files: Record<string, string>,
): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-start-options-')),
  )
  context.after(() => removeTestFolder(root))
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return root
}

/**
 * Runs a server of the repository through the product's own run (real Node, launcher, readiness and request) until it paused at its one stop, then to its response.
 * @param context - The test, which stops the server.
 * @param root - The repository's real root.
 * @param declared - The fields of the declaration that differ, and the stop's file, text and inspection.
 * @returns The value read at the stop, the response's status and the start event.
 * @example (await pauseServer(context, root, { … })).fact // => '"Ada"'
 */
async function pauseServer(
  context: TestContext,
  root: string,
  declared: Pick<
    NodeServerConfiguration,
    'entry' | 'loader' | 'packageRoot'
  > & {
    nodeOptions?: NodeOptionsDeclaration
    stop: { path: string; text: string; lineText: string }
    port: number
  },
) {
  const { stop, port, ...fields } = declared
  const line = stop.text.split('\n').indexOf(stop.lineText) + 1
  assert.ok(line > 0)
  const configuration = nodeServerConfigSchema.parse({
    version: 1,
    adapter: 'node-server',
    book: BOOK,
    ...fields,
    port,
    request: { method: 'GET', path: '/hello/Ada' },
    source: { path: stop.path, hash: sha256(stop.text), line, column: 3 },
    inspections: [{ path: 'name', mode: 'value', required: true }],
  })
  const started: unknown[] = []
  const run = createOwnedNodeServerRun({
    workspace: root,
    configuration,
    record: (type, detail) => {
      if (type === 'node-server.started') started.push(detail)
    },
    citedSources: [],
    runId: 'start-options',
    dependencies: realNodeServerDependencies(
      { executable: process.execPath, version: process.versions.node },
      20_000,
      new Map(),
    ),
  })
  context.after(() => run.stop().catch(() => undefined))
  await run.prepare()
  await run.sendRequest('key-1')
  const paused = await untilView(run, (view) => view.state === 'paused')
  assert.ok(paused.pause)
  await run.continue(paused.pause)
  const answered = await untilView(run, (view) => view.state === 'responded')
  const [detail] = started
  assert.ok(detail && typeof detail === 'object')
  return {
    fact: paused.captures[0]?.facts['value:name'],
    status: answered.response?.status,
    started: detail,
  }
}

/** The handler the servers of these tests answer with; its last line but one is the declared stop. */
const HANDLER = `type Greeting = { text: string }

export function greet(name: string): Greeting {
  return { text: 'Hello ' + name }
}
`

/** A TypeScript server entry, as `server.ts` of the Remix template, that answers through {@link HANDLER}. */
const serverText = (handler: string, port: number): string => `
import { createServer } from 'node:http'
import { greet } from './${handler}'

const port: number = ${port}
createServer((request, response) => {
  response.end(greet(String(request.url).split('/').at(-1)!).text)
}).listen(port, '127.0.0.1')
`

// Protects from: the template and the twelve demos of remix-run/remix (`node --import remix/node-tsx server.ts`) and the Nest playground of middleapi/orpc, refused for a missing tsx because no declaration could name their loader.
test("a TypeScript server behind its project's own --import loader pauses in a .tsx handler", async (context) => {
  // Arrange: the loader is a workspace package, linked into node_modules as pnpm links it.
  const port = await freeLoopbackPort()
  const root = await createRepository(context, {
    'packages/kit/package.json': JSON.stringify({
      name: 'kit',
      type: 'module',
      exports: { './node-tsx': './src/node-tsx.ts' },
    }),
    'packages/kit/src/node-tsx.ts': LOADER,
    'template/package.json': JSON.stringify({ type: 'module' }),
    'template/server.ts': serverText('controller.tsx', port),
    'template/controller.tsx': HANDLER,
  })
  await mkdir(join(root, 'template/node_modules'))
  await symlink(
    join(root, 'packages/kit'),
    join(root, 'template/node_modules/kit'),
  )

  // Act
  const run = await pauseServer(context, root, {
    packageRoot: 'template',
    entry: 'server.ts',
    loader: 'node',
    nodeOptions: { imports: ['kit/node-tsx'] },
    port,
    stop: {
      path: 'template/controller.tsx',
      text: HANDLER,
      lineText: "  return { text: 'Hello ' + name }",
    },
  })

  // Assert: the start event names the option as the command does, and the file it really loads.
  assert.equal(run.fact, 'Ada')
  assert.equal(run.status, 200)
  assert.deepEqual(Reflect.get(run.started, 'nodeOptions'), [
    '--import=kit/node-tsx',
  ])
  assert.ok(
    Reflect.get(run.started, 'args').includes(
      '<workspace>/packages/kit/src/node-tsx.ts',
    ),
  )
})

// Protects from: a repository that starts its TypeScript server with plain node (packages/fetch-router/demos/node of remix-run/remix) needing a tsx it does not install.
test('a TypeScript server runs on plain Node when its declaration says so', async (context) => {
  // Arrange
  const port = await freeLoopbackPort()
  const root = await createRepository(context, {
    'package.json': JSON.stringify({ type: 'module' }),
    'server.ts': serverText('greet.mts', port),
    'greet.mts': HANDLER,
  })

  // Act
  const run = await pauseServer(context, root, {
    packageRoot: '.',
    entry: 'server.ts',
    loader: 'node',
    port,
    stop: {
      path: 'greet.mts',
      text: HANDLER,
      lineText: "  return { text: 'Hello ' + name }",
    },
  })

  // Assert
  assert.equal(run.fact, 'Ada')
  assert.equal(Reflect.get(run.started, 'nodeOptions'), undefined)
})

/**
 * Runs the command the product builds for a script, without its debugger pause, and answers what the script printed.
 * @param root - The repository's real root.
 * @param entry - The script.
 * @param nodeOptions - The declared options, if any.
 * @returns The output and the journaled launch.
 * @example (await printedBy(root, 'check.cjs')).stdout // => 'esm'
 */
async function printedBy(
  root: string,
  entry: string,
  nodeOptions?: NodeOptionsDeclaration,
) {
  const node = { executable: process.execPath, version: process.versions.node }
  const launch = {
    ...(await resolveNodeServerLaunch(
      root,
      {
        packageRoot: '.',
        entry,
        loader: 'node',
        ...(nodeOptions ? { nodeOptions } : {}),
      },
      undefined,
      undefined,
      node.executable,
    )),
    workspace: root,
    node,
  }
  const { program, args } = launchCommandOf(launch)
  const { stdout } = await executeFile(
    program,
    args.filter((word) => !word.startsWith('--inspect-brk')),
    { cwd: root },
  )
  return { stdout: stdout.trim(), journaled: journaledLaunchOf(launch) }
}

// Protects from: `node --no-experimental-require-module test-require-cjs.cjs` of reduxjs/redux-toolkit and `node --conditions=development ssr-dev.js` of sveltejs/svelte running with other files than the project's own command loads.
test('a declared flag and condition choose the same package files as in the command of the project', async (context) => {
  // Arrange: a package whose export depends on both, as @reduxjs/toolkit and svelte have.
  const root = await createRepository(context, {
    'node_modules/dual/package.json': JSON.stringify({
      name: 'dual',
      exports: {
        '.': {
          development: './development.cjs',
          'module-sync': './module.mjs',
          default: './common.cjs',
        },
      },
    }),
    'node_modules/dual/development.cjs': "exports.build = 'development'",
    'node_modules/dual/module.mjs': "export const build = 'esm'",
    'node_modules/dual/common.cjs': "exports.build = 'cjs'",
    'check.cjs': "console.log(require('dual').build)",
  })

  // Act
  const plain = await printedBy(root, 'check.cjs')
  const withFlag = await printedBy(root, 'check.cjs', {
    flags: ['--no-experimental-require-module'],
  })
  const withCondition = await printedBy(root, 'check.cjs', {
    conditions: ['development'],
  })

  // Assert
  assert.equal(plain.stdout, 'esm')
  assert.equal(withFlag.stdout, 'cjs')
  assert.equal(withCondition.stdout, 'development')
  assert.deepEqual(Reflect.get(withFlag.journaled, 'nodeOptions'), [
    '--no-experimental-require-module',
  ])
  assert.deepEqual(withCondition.journaled.args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    '<baseline-tier-off>',
    '--conditions=development',
    '<workspace>/check.cjs',
  ])
})

// Protects from: the tests of vercel/eve that need `--import ./test/setup.ts` and `--experimental-test-module-mocks` failing in their first import, and from a setup file that gets an unwatched node:test.
test('a node --test run loads the declared setup file, which may mock a module for the cited test', async (context) => {
  // Arrange
  const testText = `import assert from 'node:assert/strict'
import { test } from 'node:test'
import { price } from './price.mts'

test('reads the mocked price', () => {
  assert.equal(price(), 7)
})
`
  const root = await createRepository(context, {
    'packages/board/package.json': JSON.stringify({ type: 'module' }),
    'packages/board/test/setup.ts': `import { mock } from 'node:test'
const amount: number = 7
mock.module('board-store', { exports: { amount } })
`,
    'packages/board/test/price.mts':
      "import { amount } from 'board-store'\nexport const price = (): number => amount\n",
    'packages/board/test/price.test.ts': testText,
    'packages/board/node_modules/board-store/package.json': JSON.stringify({
      name: 'board-store',
      type: 'module',
      exports: './index.js',
    }),
    'packages/board/node_modules/board-store/index.js':
      'export const amount = 1\n',
  })
  const testFile = 'packages/board/test/price.test.ts'
  const nodeOptions: NodeOptionsDeclaration = {
    flags: ['--experimental-test-module-mocks'],
    imports: ['./test/setup.ts'],
  }
  const configuration = nodeTestConfigSchema.parse({
    version: 1,
    adapter: 'node-native',
    book: BOOK,
    testFile,
    testHash: sha256(testText),
    testTitles: ['reads the mocked price'],
    nodeOptions,
    source: { path: testFile, hash: sha256(testText), line: 6, column: 3 },
    inspections: [{ path: 'price', mode: 'value', required: true }],
  })

  // Act: the planned and sealed command of the run, without its debugger pause.
  const plan = await planNodeNativeTestExecution({
    root,
    testFile: join(root, testFile),
    nodeOptions: {
      declared: nodeOptions,
      readNode: async () => process.execPath,
    },
  })
  const launch = await prepareNodeNativeTestLaunch(root, configuration, plan)
  context.after(() => removeTestFolder(launch.report.directory))
  await executeFile(
    process.execPath,
    launch.args.filter((word) => !word.startsWith('--inspect-brk')),
    {
      cwd: launch.workingFolder,
      env: {
        ...buildNodeTestEnvironment(),
        [NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE]: launch.windowToken,
      },
    },
  )
  const verdict = await verifyNodeNativeTestResult({
    reportFile: launch.report.file,
    testFile: launch.testFile,
    citedFile: testFile,
    testTitles: launch.testTitles,
  })

  // Assert: the manifest facts name the options too.
  assert.equal(verdict, 'passed')
  assert.deepEqual(launch.execution, {
    runner: 'node-native',
    workingFolder: 'packages/board',
    nodeOptions: [
      '--experimental-test-module-mocks',
      '--import=./test/setup.ts',
    ],
  })
})

// Protects from: a module that reads its own query starting in another mode, and two exports that differ only in it loading once.
test('an import whose export carries a query is loaded with that query, once for each', async (context) => {
  // Arrange
  const root = await createRepository(context, {
    'node_modules/kit/package.json': JSON.stringify({
      name: 'kit',
      type: 'module',
      exports: {
        './dev': './register.mjs?mode=development',
        './test': './register.mjs?mode=test#setup',
      },
    }),
    'node_modules/kit/register.mjs':
      'console.log(new URL(import.meta.url).search + new URL(import.meta.url).hash)',
    'check.cjs': "console.log('entry')",
  })

  // Act
  const run = await printedBy(root, 'check.cjs', {
    imports: ['kit/dev', 'kit/test'],
  })

  // Assert
  assert.equal(run.stdout, '?mode=development\n?mode=test#setup\nentry')
})

// Protects from: code from outside the checkout running before the entry, and from a start that fails inside Node with no word about the option.
test('an import that leads nowhere, to no file or out of the repository is refused with its name before anything starts', async (context) => {
  // Arrange
  const outside = await createRepository(context, { 'hook.mjs': '' })
  const root = await createRepository(context, {
    'app/server.js': '',
    'app/folder/index.js': '',
  })
  await symlink(join(outside, 'hook.mjs'), join(root, 'app/linked.mjs'))
  await mkdir(join(root, 'app/node_modules'))
  await symlink(outside, join(root, 'app/node_modules/store'))
  await writeFile(
    join(outside, 'package.json'),
    JSON.stringify({ name: 'store', exports: './hook.mjs' }),
  )
  const refusals: [string, RegExp][] = [
    ['tsx', /import tsx, which Node does not resolve .*ERR_MODULE_NOT_FOUND/],
    ['store/none', /ERR_PACKAGE_PATH_NOT_EXPORTED/],
    ['./missing.mjs', /import \.\/missing\.mjs, which leads to no file/],
    ['./folder', /leads to no file/],
    ['fs', /import fs, which leads to no file/],
    ['./linked.mjs', /leads outside the opened repository by its real path/],
    ['store', /leads outside the opened repository by its real path/],
  ]

  for (const [specifier, expected] of refusals) {
    // Act
    const refusal = await resolveNodeServerLaunch(
      root,
      {
        packageRoot: 'app',
        entry: 'server.js',
        loader: 'node',
        nodeOptions: { imports: [specifier] },
      },
      undefined,
      undefined,
      process.execPath,
    ).then(
      () => assert.fail(`${specifier} must be refused`),
      (error: unknown) => error,
    )
    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'NODE_SERVER_SOURCE_REFUSED')
    assert.match(refusal.message, /^node-server's nodeOptions name the import /)
    assert.match(refusal.message, expected)
  }
})

// Protects from: a flag that the learner's Node dropped ending the run with exit code 9 and no explanation.
test('a flag the configured Node does not know is refused by name', async (context) => {
  // Arrange: a stand-in for a Node of another major, which answers as Node does.
  const root = await createRepository(context, {
    'check.cjs': '',
    'bin/node':
      '#!/bin/sh\necho "$0: bad option: --no-experimental-require-module" >&2\nexit 9\n',
  })
  await chmod(join(root, 'bin/node'), 0o755)

  // Act
  const refused = resolveNodeServerLaunch(
    root,
    {
      packageRoot: '.',
      entry: 'check.cjs',
      loader: 'node',
      nodeOptions: { flags: ['--no-experimental-require-module'] },
    },
    undefined,
    undefined,
    join(root, 'bin/node'),
  )

  // Assert
  await assert.rejects(refused, {
    message:
      "node-server's nodeOptions are not known to the Node that runs this repository (codebook.nodeExecutable): it has no option --no-experimental-require-module.",
  })
})
