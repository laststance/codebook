import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import type { DebugAdapterTrackerFactory, DebugSession } from 'vscode'
import { z } from 'zod'

import type { ConfiguredBrowserRun } from '../configuredBrowserRun'
import { configuredDefinitionSchema } from '../configuredStudySchemas'
import type * as EnvironmentModule from '../environment'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { createCrossRuntimeStudy } from './utils/createCrossRuntimeStudy'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { RUST_TEST_ENVIRONMENT_STUBS } from './utils/rustTestEnvironmentStubs'

const execFileAsync = promisify(execFile)

test('untrusted, remote and virtual workspaces reject execution before creating any runtime', async () => {
  // Arrange
  const workspace = {
      isTrusted: false,
      workspaceFolders: [{ uri: { scheme: 'file', fsPath: '/workspace' } }],
    },
    env = { remoteName: '' }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      vscode: { workspace, env },
    },
  )
  // Act / Assert
  assert.throws(() => boundary.requireWorkspace(), /Trust this workspace/)
  workspace.isTrusted = true
  env.remoteName = 'ssh-remote'
  assert.throws(
    () => boundary.requireWorkspace(),
    /Open a trusted file workspace on this machine or in WSL; other remote and virtual workspaces are not supported\./,
  )
  env.remoteName = 'wsl'
  workspace.workspaceFolders[0]!.uri.scheme = 'virtual'
  assert.throws(() => boundary.requireWorkspace(), /file workspace/)
  env.remoteName = ''
  assert.throws(() => boundary.requireWorkspace(), /file workspace/)
  workspace.workspaceFolders[0]!.uri.scheme = 'file'
  assert.equal(boundary.requireWorkspace(), '/workspace')
})

// Value: protects=Codebook on VS Code or Cursor for Windows opened on a repository in WSL; fails_when=a WSL remote file workspace is refused like any other remote, so Set Up AI Chat and status answer "not supported"; why_new=the boundary test only proved that every remote is refused (Cycle 0044 row N-1); seam=none; no_claim=the host's real workspace-trust prompt
test('a trusted file workspace opened in WSL is accepted and its prerequisites answer ready', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wsl-'))
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
  )
  await mkdir(join(directory, 'dist'))
  await writeFile(
    join(directory, 'dist/build.json'),
    JSON.stringify({
      revision: 'fixture',
      dirty: false,
      sourceHash: 'fixture',
    }),
  )
  const chromeExecutable = join(directory, 'chrome')
  await writeFile(chromeExecutable, '#!/bin/sh\n', { mode: 0o755 })
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      'node:util': {
        promisify: () => async () => ({ stdout: 'Google Chrome 140.0' }),
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (key: string, fallback: string) =>
              key === 'chromeExecutable' ? chromeExecutable : fallback,
          }),
        },
        env: {
          appRoot: directory,
          appName: 'Visual Studio Code',
          remoteName: 'wsl',
        },
        version: '1.140.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  // Act
  const workspace = boundary.requireWorkspace()
  const environment = await boundary.createEnvironment({
    extensionPath: directory,
  })
  context.after(() => environment.dispose())
  const prerequisites = await environment.prerequisites()
  // Assert
  assert.equal(workspace, directory)
  assert.deepEqual([...prerequisites.missing], [])
  assert.equal(prerequisites.ready, true)
})

// Value: protects=codebook_status naming an older root Vitest under profiles['node-test'] before any start, while the shared prerequisites stay ready; fails_when=the node-test profile reads ready with Vitest 2, its vitestSearch is not unusable, or the Vitest sentence leaks into the browser profile's prerequisites; why_new=the Vitest check ran only inside the launch (X9, EN11, AC18); Cycle 0053 replaced the root-only sentence with the readiness search's (task 4, R3); seam=the editor and its settings are fakes, the repository's node_modules is real; no_claim=a Vitest in a package (searchRepositoryVitest tests)
test('a workspace whose root Vitest is older than 3 makes the node-test profile name it before any start', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-vitest-status-'))
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
  )
  await mkdir(join(directory, 'dist'))
  await writeFile(
    join(directory, 'dist/build.json'),
    JSON.stringify({
      revision: 'fixture',
      dirty: false,
      sourceHash: 'fixture',
    }),
  )
  await mkdir(join(directory, 'node_modules', 'vitest'), { recursive: true })
  await writeFile(
    join(directory, 'node_modules', 'vitest', 'package.json'),
    JSON.stringify({ name: 'vitest', version: '2.1.8' }),
  )
  const chromeExecutable = join(directory, 'chrome')
  await writeFile(chromeExecutable, '#!/bin/sh\n', { mode: 0o755 })
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      'node:util': {
        promisify: () => async () => ({ stdout: 'Google Chrome 140.0' }),
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (key: string, fallback: string) =>
              key === 'chromeExecutable' ? chromeExecutable : fallback,
          }),
        },
        env: {
          appRoot: directory,
          appName: 'Visual Studio Code',
          remoteName: 'wsl',
        },
        version: '1.140.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment({
    extensionPath: directory,
  })
  context.after(() => environment.dispose())

  // Act
  const prerequisites = await environment.prerequisites()

  // Assert
  assert.equal(prerequisites.ready, true)
  const nodeTest = prerequisites.profiles?.['node-test']
  // The module runs in its own context: its objects are copied into this one before they are compared.
  assert.deepEqual(
    {
      ready: nodeTest?.ready,
      missing: [...(nodeTest?.missing ?? [])],
      vitestSearch: nodeTest?.vitestSearch,
    },
    {
      ready: false,
      missing: [
        "node-test needs Vitest 3 or later at the repository root or in one of its packages; the first one found, ./node_modules/vitest, is 2.1.8. Ask the learner to install or upgrade it, then call codebook_status again. A start looks for Vitest in the cited test's own package, whatever this search found.",
      ],
      vitestSearch: 'unusable',
    },
  )
  assert.ok(
    !prerequisites.profiles?.['repository-browser']?.missing.some((sentence) =>
      sentence.includes('Vitest'),
    ),
  )
})

/**
 * Creates the real environment over a temporary repository that holds a scheduler source and test, for the node-test profile and the preparation check.
 * @param context - The test, which removes the folder and disposes the environment when it ends.
 * @param options - The root Vitest's version (none writes no package), or a replacement for the readiness search that fails.
 * @returns The environment, the repository's folder and the scheduler's test configuration citing both files by their current hashes.
 * @example const { environment, directory } = await createNodeTestEnvironment(context, { vitestVersion: '4.1.11' })
 */
async function createNodeTestEnvironment(
  context: TestContext,
  options: {
    vitestVersion?: string
    searchRepositoryVitest?: () => Promise<never>
  },
): Promise<{
  environment: Awaited<ReturnType<typeof EnvironmentModule.createEnvironment>>
  directory: string
  configuration: NodeTestConfiguration
}> {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-node-env-')),
  )
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
  )
  await mkdir(join(directory, 'dist'))
  await writeFile(
    join(directory, 'dist/build.json'),
    JSON.stringify({
      revision: 'fixture',
      dirty: false,
      sourceHash: 'fixture',
    }),
  )
  if (options.vitestVersion) {
    await mkdir(join(directory, 'node_modules', 'vitest'), { recursive: true })
    await writeFile(
      join(directory, 'node_modules', 'vitest', 'package.json'),
      JSON.stringify({ name: 'vitest', version: options.vitestVersion }),
    )
    // The preparation check also needs the root Vitest's program file (F57).
    await writeFile(
      join(directory, 'node_modules', 'vitest', 'vitest.mjs'),
      'export {}\n',
    )
  }
  const sourceText = 'export const nextRun = schedule(job, 5_000)\n'
  const testText = 'test("runs a delayed job after its timer", () => {})\n'
  await mkdir(join(directory, 'src'))
  await writeFile(join(directory, 'src', 'scheduler.ts'), sourceText)
  await writeFile(join(directory, 'src', 'scheduler.test.ts'), testText)
  const chromeExecutable = join(directory, 'chrome')
  await writeFile(chromeExecutable, '#!/bin/sh\n', { mode: 0o755 })
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      ...(options.searchRepositoryVitest
        ? {
            './utils/searchRepositoryVitest': {
              searchRepositoryVitest: options.searchRepositoryVitest,
            },
          }
        : {}),
      'node:util': {
        promisify: () => async () => ({ stdout: 'Google Chrome 140.0' }),
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          // No cited source is open in the editor, so the preparation check compares nothing with the editor's text (F57).
          textDocuments: [],
          getConfiguration: () => ({
            get: (key: string, fallback: string) =>
              key === 'chromeExecutable' ? chromeExecutable : fallback,
          }),
        },
        env: {
          appRoot: directory,
          appName: 'Visual Studio Code',
          remoteName: 'wsl',
        },
        version: '1.140.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment({
    extensionPath: directory,
  })
  context.after(() => environment.dispose())
  return {
    environment,
    directory,
    configuration: {
      version: 1,
      adapter: 'vitest-node',
      book: {
        bookId: 'scheduler',
        revision: 1,
        nodeId: 'timer',
        anchorIndex: 0,
      },
      testFile: 'src/scheduler.test.ts',
      testHash: sha256(testText),
      testTitles: ['job scheduler', 'runs a delayed job after its timer'],
      source: {
        path: 'src/scheduler.ts',
        hash: sha256(sourceText),
        line: 1,
        column: 1,
      },
      inspections: [{ path: 'nextRun', mode: 'value', required: true }],
    },
  }
}

// Value: protects=the node-test profile's ready path for a supported root Vitest; fails_when=Vitest 3 or 4 at the root leaves the profile not ready, or its missing list is not empty; why_new=only the older-Vitest row existed (F67); seam=the editor and its settings are fakes, the repository's node_modules is real; no_claim=package-root Vitest
test('a workspace whose root Vitest is 3 or later makes the node-test profile ready with nothing missing', async (context) => {
  // Arrange
  const { environment: env3 } = await createNodeTestEnvironment(context, {
    vitestVersion: '3.1.4',
  })
  const { environment: env4 } = await createNodeTestEnvironment(context, {
    vitestVersion: '4.1.11',
  })

  // Act
  const prerequisites3 = await env3.prerequisites()
  const prerequisites4 = await env4.prerequisites()

  // Assert
  for (const prerequisites of [prerequisites3, prerequisites4]) {
    const nodeTest = prerequisites.profiles?.['node-test']
    assert.deepEqual(
      { ready: nodeTest?.ready, missing: [...(nodeTest?.missing ?? [])] },
      { ready: true, missing: [] },
    )
  }
})

// Value: protects=codebook_status from naming this machine's paths when the Vitest search cannot read the repository; fails_when=the reason carries the repository's absolute path, or the failure is not reported as a not-ready node-test profile whose search reads incomplete; why_new=the catch printed String(error) (F10) and was untested (F67); Cycle 0053 replaced the root read with the readiness search (task 4); seam=the readiness search throws as a file system would; no_claim=other read errors
test('a Vitest search that cannot read the repository is reported without the repository path', async (context) => {
  // Arrange
  let directoryOfRead = ''
  const { environment, directory } = await createNodeTestEnvironment(context, {
    searchRepositoryVitest: async () => {
      throw new Error(
        `EACCES: permission denied, open '${directoryOfRead}/node_modules/vitest/package.json'`,
      )
    },
  })
  directoryOfRead = directory

  // Act
  const prerequisites = await environment.prerequisites()

  // Assert
  const nodeTest = prerequisites.profiles?.['node-test']
  assert.deepEqual(
    {
      ready: nodeTest?.ready,
      missing: [...(nodeTest?.missing ?? [])],
      vitestSearch: nodeTest?.vitestSearch,
    },
    {
      ready: false,
      missing: [
        "node-test could not finish looking for Vitest in the repository: EACCES: permission denied, open '<workspace>/node_modules/vitest/package.json'. A start still checks the cited test's own package.",
      ],
      vitestSearch: 'incomplete',
    },
  )
})

// Value: protects=a vitest-node start's own prerequisites in the real environment: ready on the editor and the external Node alone, without waiting on or running the repository-wide Vitest search (a bun-test start needs no Node: environmentBunTestStart tests); fails_when=the start's prerequisites call the Vitest search again, so a repository whose search is slow or fails (or holds no root Vitest) delays or refuses a start whose test has its own package Vitest; why_new=the service tests replace nodeTestStartPrerequisites with fakes, so the real environment's version had no test; seam=the real environment over a repository without any Vitest, with a Vitest search that fails if it is called; no_claim=a missing external Node (the service test names that refusal)
test('a node-test start is ready on the editor and Node alone, without running the Vitest search', async (context) => {
  // Arrange
  let searches = 0
  const { environment } = await createNodeTestEnvironment(context, {
    searchRepositoryVitest: async () => {
      searches++
      throw new Error('the start must not search the repository for Vitest')
    },
  })

  // Act
  const prerequisites =
    await environment.nodeTestStartPrerequisites?.('vitest-node')

  // Assert
  assert.deepEqual(
    {
      ready: prerequisites?.ready,
      missing: [...(prerequisites?.missing ?? [])],
    },
    { ready: true, missing: [] },
  )
  assert.equal(searches, 0)
})

// Value: protects=a node-test run created without the plan of the pre-history check being refused instead of launching with a guessed Vitest root; fails_when=createNodeTestRun builds an owned run from an undefined plan, so a run that skipped the check starts Vitest in the wrong folder or crashes later with a TypeError; why_new=the guard in createNodeTestRun was added with the plan and no test reaches it; seam=the real environment, no run is created; no_claim=a run created with a plan (service and owned-run tests)
test('a node-test run created without its preparation plan is refused', async (context) => {
  // Arrange
  const { environment, configuration } = await createNodeTestEnvironment(
    context,
    { vitestVersion: '5.0.2' },
  )

  // Act
  const refusal = await environment
    .createNodeTestRun?.(configuration, () => undefined, [], undefined)
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    )

  // Assert
  assert.deepEqual(
    z.object({ code: z.string(), message: z.string() }).parse(refusal),
    {
      code: 'PREREQUISITE_MISSING',
      message:
        'The node-test run has no execution plan from its preparation check.',
    },
  )
})

// Value: protects=the environment's own wiring of the preparation check that service tests replace with fakes; fails_when=checkNodeTestFiles is not reached with the opened repository, so a changed test file starts a run, or a matching configuration is refused; why_new=the optional member was exercised only through fakes (F30); seam=real files, real environment; no_claim=Vitest's selection of the test
test('the environment refuses a node-test configuration whose test file changed and accepts one that still matches', async (context) => {
  // Arrange
  const { environment, directory, configuration } =
    await createNodeTestEnvironment(context, { vitestVersion: '4.1.11' })
  const control = {
    signal: new AbortController().signal,
    deadlineAt: Date.now() + 60_000,
    now: Date.now,
  }
  const unchanged = await environment
    .checkNodeTestFiles?.(configuration, [], control)
    .then(
      () => 'accepted',
      (error: unknown) => String(error),
    )
  await writeFile(
    join(directory, 'src', 'scheduler.test.ts'),
    'test.skip("x")\n',
  )

  // Act
  const changed = await environment
    .checkNodeTestFiles?.(configuration, [], control)
    .then(
      () => 'accepted',
      (error: unknown) => String(error),
    )

  // Assert
  assert.equal(unchanged, 'accepted')
  assert.match(
    changed ?? '',
    /node-test preparation refused: testHash [0-9a-f]{64} does not match src\/scheduler\.test\.ts/,
  )
})

// Value: protects=a Linux or WSL learner who never set codebook.chromeExecutable; fails_when=the unset setting still names the macOS bundle path and status answers only "configure an installed executable Chrome"; why_new=the prerequisite test configured an absent path on every platform (Cycle 0044 row N-6); seam=the package.json default read as VS Code applies it
for (const scenario of [
  { name: 'google-chrome on PATH is used', installed: true },
  {
    name: 'no Chrome on PATH is named with a Linux remedy',
    installed: false,
  },
])
  test(`on Linux with codebook.chromeExecutable unset, ${scenario.name}`, async (context) => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'codebook-linux-chrome-'))
    context.after(() => removeTestFolder(directory))
    await writeFile(
      join(directory, 'product.json'),
      JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
    )
    await mkdir(join(directory, 'dist'))
    await writeFile(
      join(directory, 'dist/build.json'),
      JSON.stringify({
        revision: 'fixture',
        dirty: false,
        sourceHash: 'fixture',
      }),
    )
    const binDirectory = join(directory, 'bin')
    await mkdir(binDirectory)
    if (scenario.installed)
      await writeFile(join(binDirectory, 'google-chrome'), '#!/bin/sh\n', {
        mode: 0o755,
      })
    const manifest = z
      .object({
        contributes: z.object({
          configuration: z.object({
            properties: z.record(
              z.string(),
              z.object({ default: z.unknown().optional() }),
            ),
          }),
        }),
      })
      .parse(
        JSON.parse(
          await readFile(resolve(__dirname, '../../package.json'), 'utf8'),
        ),
      )
    const disposable = { dispose(): void {} }
    const boundary = await loadModule<typeof EnvironmentModule>(
      resolve(__dirname, '../environment.js'),
      {
        './configuredBrowserRun': {},
        ...RUST_TEST_ENVIRONMENT_STUBS,
        './utils/resolveExternalNodeExecutable': {
          resolveExternalNodeExecutable: async () => '/external/node',
        },
        'node:util': {
          promisify: () => async () => ({ stdout: 'Google Chrome 140.0' }),
        },
        vscode: {
          workspace: {
            isTrusted: true,
            workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
            // An unset setting answers the manifest default, as VS Code does.
            getConfiguration: () => ({
              get: (key: string, fallback: unknown) =>
                manifest.contributes.configuration.properties[`codebook.${key}`]
                  ?.default ?? fallback,
            }),
          },
          env: { appRoot: directory, appName: 'Visual Studio Code' },
          version: '1.140.0',
          extensions: { getExtension: () => ({}) },
          debug: {
            registerDebugAdapterTrackerFactory: () => disposable,
            onDidTerminateDebugSession: () => disposable,
            onDidChangeActiveDebugSession: () => disposable,
          },
        },
      },
      {
        process: { platform: 'linux', env: { PATH: binDirectory } },
      },
    )
    const environment = await boundary.createEnvironment({
      extensionPath: directory,
    })
    context.after(() => environment.dispose())
    // Act
    const prerequisites = await environment.prerequisites()
    // Assert
    if (scenario.installed) {
      assert.deepEqual([...prerequisites.missing], [])
      assert.equal(prerequisites.ready, true)
    } else {
      assert.equal(prerequisites.ready, false)
      assert.deepEqual(
        [...prerequisites.missing],
        [
          'codebook.chromeExecutable: no google-chrome, google-chrome-stable, chromium or chromium-browser is on PATH. Install Google Chrome for Linux (or Chromium), or set codebook.chromeExecutable to its executable path.',
        ],
      )
    }
  })

/**
 * Creates the real environment of a Linux window whose `codebook.chromeExecutable` is unset, over two PATH directories the test fills, and records every executable check the environment makes and every binary it asks for its version.
 * @param context - The test, which removes the temporary folder and disposes the environment when it ends.
 * @returns The environment, the first PATH directory (kept empty), the second (where a test installs browsers), the checked paths and the binaries asked for a version, both in order.
 * @example
 * const linux = await linuxEnvironmentWithUnsetChrome(context)
 * await writeFile(join(linux.installDirectory, 'chromium'), '#!/bin/sh\n', { mode: 0o755 })
 * await linux.environment.prerequisites() // linux.checked => every path probed, then the found one once more
 */
async function linuxEnvironmentWithUnsetChrome(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-chrome-lookup-'))
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
  )
  await mkdir(join(directory, 'dist'))
  await writeFile(
    join(directory, 'dist/build.json'),
    JSON.stringify({
      revision: 'fixture',
      dirty: false,
      sourceHash: 'fixture',
    }),
  )
  const emptyDirectory = join(directory, 'empty-bin'),
    installDirectory = join(directory, 'bin')
  await mkdir(emptyDirectory)
  await mkdir(installDirectory)
  const checked: string[] = [],
    versionAsked: string[] = []
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      // The real filesystem answers; every executable check is recorded first.
      'node:fs/promises': {
        readFile,
        access: (path: string, mode?: number) => {
          checked.push(path)
          return access(path, mode)
        },
      },
      'node:util': {
        promisify: () => async (binary: string) => {
          versionAsked.push(binary)
          return { stdout: 'Chromium 140.0' }
        },
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (key: string, fallback: unknown) =>
              key === 'chromeExecutable' ? '' : fallback,
          }),
        },
        env: { appRoot: directory, appName: 'Visual Studio Code' },
        version: '1.140.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
    {
      process: {
        platform: 'linux',
        env: { PATH: `${emptyDirectory}:${installDirectory}` },
      },
    },
  )
  const environment = await boundary.createEnvironment({
    extensionPath: directory,
  })
  context.after(() => environment.dispose())
  return {
    environment,
    emptyDirectory,
    installDirectory,
    checked,
    versionAsked,
  }
}

// Cycle 0045 (SP-4): red while every prerequisite check probed every Chrome name in every PATH directory again (98 ms on a host without Chrome).
test('a second status read with the same setting and PATH does not search the PATH for Chrome again', async (context) => {
  // Arrange: Chromium, the third name searched, is installed in the second PATH directory.
  const linux = await linuxEnvironmentWithUnsetChrome(context)
  const chromium = join(linux.installDirectory, 'chromium')
  await writeFile(chromium, '#!/bin/sh\n', { mode: 0o755 })
  const first = await linux.environment.prerequisites()
  const checkedByFirstRead = linux.checked.splice(0)
  // Act
  const second = await linux.environment.prerequisites()
  // Assert
  assert.deepEqual(checkedByFirstRead, [
    join(linux.emptyDirectory, 'google-chrome'),
    join(linux.installDirectory, 'google-chrome'),
    join(linux.emptyDirectory, 'google-chrome-stable'),
    join(linux.installDirectory, 'google-chrome-stable'),
    join(linux.emptyDirectory, 'chromium'),
    chromium,
    chromium,
  ])
  // The remembered executable is checked once by the lookup and once by the prerequisite itself; no other path is probed.
  assert.deepEqual(linux.checked, [chromium, chromium])
  assert.deepEqual([...first.missing], [])
  assert.deepEqual([...second.missing], [])
  assert.equal(second.ready, true)
})

test('a second status read after no Chrome was found on PATH answers the same remedy without probing the PATH again', async (context) => {
  // Arrange
  const linux = await linuxEnvironmentWithUnsetChrome(context)
  await linux.environment.prerequisites()
  const checkedByFirstRead = linux.checked.splice(0)
  // Act
  const second = await linux.environment.prerequisites()
  // Assert
  assert.equal(checkedByFirstRead.length, 8)
  assert.deepEqual(linux.checked, [])
  assert.equal(second.ready, false)
  assert.deepEqual(
    [...second.missing],
    [
      'codebook.chromeExecutable: no google-chrome, google-chrome-stable, chromium or chromium-browser is on PATH. Install Google Chrome for Linux (or Chromium), or set codebook.chromeExecutable to its executable path.',
    ],
  )
})

// Cycle 0045 (PC-3.6): a remembered executable that is gone must not become "configure an installed executable Chrome" while another browser is on the PATH.
test('after the Chrome found on PATH is uninstalled and Chromium installed, the next status read is ready with Chromium', async (context) => {
  // Arrange
  const linux = await linuxEnvironmentWithUnsetChrome(context)
  const chrome = join(linux.installDirectory, 'google-chrome'),
    chromium = join(linux.installDirectory, 'chromium')
  await writeFile(chrome, '#!/bin/sh\n', { mode: 0o755 })
  await linux.environment.prerequisites()
  await rm(chrome)
  await writeFile(chromium, '#!/bin/sh\n', { mode: 0o755 })
  // Act
  const afterTheSwitch = await linux.environment.prerequisites()
  // Assert
  assert.deepEqual([...afterTheSwitch.missing], [])
  assert.equal(afterTheSwitch.ready, true)
  assert.deepEqual(linux.versionAsked, [chrome, chromium])
})

test('the configured environment routes only owned DAP responses and reveals immutable Study source without a demo or raw-tab fallback', async (context) => {
  // Arrange: constructor/host effects are controlled; the environment bridge and prerequisite decisions are real.
  const directory = await mkdtemp(join(tmpdir(), 'codebook-environment-'))
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '3.21.13', commit: 'fixture' }),
  )
  const filesystem = await import('node:fs/promises'),
    accesses: string[] = [],
    messages: string[] = [],
    instances: SelectedRun[] = []
  let ownedLock: { path: string; dev: bigint; ino: bigint } | undefined,
    runStatus: 'preparing' | 'ready' = 'ready',
    cleaning = false
  let factory: DebugAdapterTrackerFactory | undefined,
    revealed = false
  const revealedPaths: string[] = []
  class SelectedRun {
    readonly id = 'configured-run'
    readonly activeSessions = new Set<string>()
    readonly evidence = { record(): void {} }
    snapshots: readonly { id: string; declaredIndex?: number }[] =
      createConfiguredStudy().observations
    constructor(
      readonly options: ConstructorParameters<typeof ConfiguredBrowserRun>[0],
    ) {
      instances.push(this)
    }
    owner(session: DebugSession) {
      return session.id === 'selected'
    }
    addSession(session: DebugSession): void {
      this.activeSessions.add(session.id)
    }
    onRequest(): void {
      messages.push('request')
    }
    onResponse(): void {
      messages.push('response')
    }
    onEvent(): void {
      messages.push('event')
    }
    view() {
      return {
        status: runStatus,
        cleaned: false,
        snapshots: this.snapshots,
      }
    }
    terminated(): void {}
    fail(): void {
      messages.push('failed')
    }
    ownsDevelopmentLock() {
      return ownedLock
    }
    isCleaning() {
      return cleaning
    }
  }
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': { ConfiguredBrowserRun: SelectedRun },
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      'node:fs/promises': {
        ...filesystem,
        access: async (path: string) => {
          accesses.push(path)
          if (path.includes('/dist/demo/'))
            throw new Error('No installed demo fixtures')
        },
      },
      'node:util': {
        promisify: () => async (file: string) => ({
          stdout:
            file === 'node'
              ? JSON.stringify({
                  version: '24.21.0',
                  executable: '/external/node',
                })
              : 'Chrome fixture',
        }),
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (_key: string, fallback: string) => fallback,
          }),
        },
        env: { appRoot: directory, appName: 'Cursor' },
        version: '1.128.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: (
            _kind: string,
            value: DebugAdapterTrackerFactory,
          ) => {
            factory = value
            return disposable
          },
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment(
    { extensionPath: resolve(__dirname, '../..') },
    {
      createViewport: () => {
        throw new Error('No renderer acquisition in a factory test')
      },
      revealSource: async (_snapshot: unknown, path: string) => {
        revealedPaths.push(path)
        return revealed
      },
    },
  )
  context.after(() => environment.dispose())
  await mkdir(join(directory, 'node_modules/next/dist/bin'), {
    recursive: true,
  })
  const nextExecutable = join(directory, 'node_modules/next/dist/bin/next')
  await writeFile(nextExecutable, 'Next fixture')
  await mkdir(join(directory, '.next/dev'), { recursive: true })
  await writeFile(join(directory, '.next/dev/lock'), 'owned run fixture')
  // The run reads its lock with exact numbers, so the stand-in does too.
  const lockStatus = await lstat(join(directory, '.next/dev/lock'), {
    bigint: true,
  })
  ownedLock = {
    path: join(directory, '.next/dev/lock'),
    dev: lockStatus.dev,
    ino: lockStatus.ino,
  }
  assert.equal(
    (await environment.prerequisites()).profiles?.['repository-browser']?.ready,
    false,
  )
  const cancellation = new AbortController(),
    control = {
      signal: cancellation.signal,
      deadlineAt: 600000,
      preparationDeadlineAt: 90000,
    }
  const fixture = createConfiguredStudy()
  const definition = configuredDefinitionSchema.parse({
    configuration: fixture.configuration,
    configurationHash: fixture.configurationHash,
    descriptor: fixture.descriptor,
  })
  // Act
  const runtime = await environment.createRuntime(
      join(directory, 'runtime'),
      definition,
      control,
    ),
    selected = instances[0]!
  runStatus = 'preparing'
  ownedLock = undefined
  const preparing = await environment.prerequisites()
  assert.equal(preparing.profiles?.['repository-browser']?.ready, false)
  assert.match(
    preparing.profiles?.['repository-browser']?.missing.join(' ') ?? '',
    /Poll the current run; do not stop its process/,
  )
  assert.doesNotMatch(
    preparing.profiles?.['repository-browser']?.missing.join(' ') ?? '',
    /belongs to another process/,
  )
  // A start of next-dev-webpack refuses while a managed run prepares, so its adapter status says not ready too (Cycle 0064 task 14).
  const preparingNext =
    preparing.profiles?.['repository-browser']?.adapters?.['next-dev-webpack']
  assert.equal(preparingNext?.ready, false)
  assert.match(
    preparingNext?.missing.join(' ') ?? '',
    /Poll the current run; do not stop its process/,
  )
  runStatus = 'ready'
  ownedLock = {
    path: join(directory, '.next/dev/lock'),
    dev: lockStatus.dev,
    ino: lockStatus.ino,
  }
  assert.equal(
    (await environment.prerequisites()).profiles?.['repository-browser']?.ready,
    true,
  )
  cleaning = true
  ownedLock = undefined
  const releasing = await environment.prerequisites()
  assert.equal(releasing.profiles?.['repository-browser']?.ready, false)
  assert.match(
    releasing.profiles?.['repository-browser']?.missing.join(' ') ?? '',
    /releasing its managed run/,
  )
  assert.doesNotMatch(
    releasing.profiles?.['repository-browser']?.missing.join(' ') ?? '',
    /belongs to another process/,
  )
  cleaning = false
  ownedLock = {
    path: join(directory, '.next/dev/lock'),
    dev: lockStatus.dev,
    ino: lockStatus.ino,
  }
  const lockPath = join(directory, '.next/dev/lock'),
    ownedLockBackup = join(directory, '.next/dev/lock.owned')
  await rename(lockPath, ownedLockBackup)
  await writeFile(lockPath, 'foreign lock')
  const replacedDuringRun = await environment.prerequisites()
  assert.equal(replacedDuringRun.profiles?.['repository-browser']?.ready, false)
  assert.match(
    replacedDuringRun.profiles?.['repository-browser']?.missing.join(' ') ?? '',
    /lock/,
  )
  await rm(lockPath)
  await rename(ownedLockBackup, lockPath)
  await rm(nextExecutable)
  const missingDuringRun = await environment.prerequisites()
  assert.equal(missingDuringRun.profiles?.['repository-browser']?.ready, false)
  assert.match(
    missingDuringRun.profiles?.['repository-browser']?.missing.join(' ') ?? '',
    /Next/,
  )
  await writeFile(nextExecutable, 'Next fixture')
  const session: DebugSession = {
    id: 'selected',
    type: 'pwa-chrome',
    name: 'selected',
    workspaceFolder: undefined,
    configuration: { type: 'pwa-chrome', request: 'launch', name: 'selected' },
    customRequest: async () => ({}),
    getDebugProtocolBreakpoint: async () => undefined,
  }
  const tracker = await factory!.createDebugAdapterTracker(session)
  tracker?.onWillReceiveMessage?.({
    type: 'request',
    command: 'setBreakpoints',
  })
  tracker?.onDidSendMessage?.({ type: 'response', command: 'setBreakpoints' })
  tracker?.onDidSendMessage?.({ type: 'event', event: 'stopped' })
  // Assert
  assert.equal(runtime.id, 'configured-run')
  assert.equal(selected.options.control, control)
  assert.equal(selected.options.definition, definition)
  assert.equal(selected.options.host.id, 'cursor')
  assert.deepEqual(messages, ['request', 'response', 'event'])
  assert.equal(
    await factory!.createDebugAdapterTracker({ ...session, id: 'foreign' }),
    undefined,
  )
  assert.equal(
    accesses.some((path) => path.includes('/dist/demo/')),
    false,
  )
  await assert.rejects(
    selected.options.revealSource(createConfiguredStudy().observations[0]!),
    { code: 'EVIDENCE_UNAVAILABLE' },
  )
  revealed = true
  await selected.options.revealSource(createConfiguredStudy().observations[0]!)
  await assert.rejects(
    selected.options.revealSource({
      ...createConfiguredStudy().observations[0]!,
      id: 'foreign-snapshot',
    }),
    { code: 'EVIDENCE_UNAVAILABLE' },
  )
  cancellation.abort()
  await assert.rejects(
    environment.createRuntime(
      join(directory, 'cancelled'),
      definition,
      control,
    ),
    /abort/i,
  )
  assert.equal(instances.length, 1)
  // Cycle 0071 (H2): a render that paused declared stop B before declared stop A opens B's file for B's pause.
  // protects=Open source on a live pause names the file of the paused stop; fails_when=the declared stop is taken from the snapshot's commit position; no_claim=native editor reveal
  // Arrange
  const crossRuntime = createCrossRuntimeStudy()
  const outOfOrder = configuredDefinitionSchema.parse({
    configuration: crossRuntime.configuration,
    configurationHash: crossRuntime.configurationHash,
    descriptor: crossRuntime.descriptor,
  })
  const secondRun = await environment.createRuntime(
    join(directory, 'out-of-order'),
    outOfOrder,
    {
      signal: new AbortController().signal,
      deadlineAt: 600000,
      preparationDeadlineAt: 90000,
    },
  )
  assert.equal(secondRun.id, 'configured-run')
  const outOfOrderRun = instances[1]!
  const [declaredA, declaredB] = crossRuntime.observations
  outOfOrderRun.snapshots = [
    { id: declaredB!.id, declaredIndex: 1 },
    { id: declaredA!.id, declaredIndex: 0 },
  ]
  revealedPaths.length = 0
  revealed = true
  // Act
  await outOfOrderRun.options.revealSource(declaredB!)
  await outOfOrderRun.options.revealSource(declaredA!)
  // Assert
  assert.deepEqual(revealedPaths, [
    join(directory, 'src/mode.ts'),
    join(directory, 'src/theme.ts'),
  ])
})

// Cycle 0044 (0042-SR1): red while a finished run stayed in the environment's run map for the window's life, with its journal and script maps.
test('a released configured run is dropped when the next one is created, so the debugger sessions of a finished run are no longer routed', async (context) => {
  // Arrange: constructor and host effects are controlled; the environment's run map and prerequisite decisions are real.
  const directory = await mkdtemp(join(tmpdir(), 'codebook-environment-'))
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '3.21.13', commit: 'fixture' }),
  )
  await mkdir(join(directory, 'node_modules/next/dist/bin'), {
    recursive: true,
  })
  await writeFile(
    join(directory, 'node_modules/next/dist/bin/next'),
    'Next fixture',
  )
  const filesystem = await import('node:fs/promises'),
    instances: OwnedRun[] = []
  let factory: DebugAdapterTrackerFactory | undefined
  class OwnedRun {
    readonly id = `configured-run-${instances.length + 1}`
    readonly activeSessions = new Set<string>()
    readonly evidence = { record(): void {} }
    cleaned = false
    constructor() {
      instances.push(this)
    }
    owner(session: DebugSession) {
      return session.id === this.id
    }
    addSession(): void {}
    onRequest(): void {}
    onResponse(): void {}
    onEvent(): void {}
    view() {
      return { status: 'ready', cleaned: this.cleaned, snapshots: [] }
    }
    terminated(): void {}
    fail(): void {}
    ownsDevelopmentLock() {
      return undefined
    }
    isCleaning() {
      return false
    }
  }
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': { ConfiguredBrowserRun: OwnedRun },
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      'node:fs/promises': { ...filesystem, access: async () => undefined },
      'node:util': {
        promisify: () => async (file: string) => ({
          stdout:
            file === 'node'
              ? JSON.stringify({
                  version: '24.21.0',
                  executable: '/external/node',
                })
              : 'Chrome fixture',
        }),
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (_key: string, fallback: string) => fallback,
          }),
        },
        env: { appRoot: directory, appName: 'Cursor' },
        version: '1.128.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: (
            _kind: string,
            value: DebugAdapterTrackerFactory,
          ) => {
            factory = value
            return disposable
          },
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment({
    extensionPath: resolve(__dirname, '../..'),
  })
  context.after(() => environment.dispose())
  const fixture = createConfiguredStudy()
  const definition = configuredDefinitionSchema.parse({
    configuration: fixture.configuration,
    configurationHash: fixture.configurationHash,
    descriptor: fixture.descriptor,
  })
  const session = (id: string): DebugSession => ({
    id,
    type: 'pwa-chrome',
    name: id,
    workspaceFolder: undefined,
    configuration: { type: 'pwa-chrome', request: 'launch', name: id },
    customRequest: async () => ({}),
    getDebugProtocolBreakpoint: async () => undefined,
  })
  await environment.createRuntime(join(directory, 'first'), definition)
  const routedWhileLive = await factory!.createDebugAdapterTracker(
    session('configured-run-1'),
  )
  // Act: the first run is released, and a second one is created.
  instances[0]!.cleaned = true
  await environment.createRuntime(join(directory, 'second'), definition)
  const routedAfterRelease = await factory!.createDebugAdapterTracker(
    session('configured-run-1'),
  )
  const secondRouted = await factory!.createDebugAdapterTracker(
    session('configured-run-2'),
  )
  // Assert
  assert.notEqual(routedWhileLive, undefined)
  assert.equal(routedAfterRelease, undefined)
  assert.notEqual(secondRouted, undefined)
})

test('missing Node Chrome and debugger prerequisites identify configuration keys without starting a runtime', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-prerequisite-'))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '1.138.0', commit: 'fixture' }),
  )
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: () => join(directory, 'absent-executable'),
          }),
        },
        env: { appRoot: directory, appName: 'Visual Studio Code' },
        version: '1.138.0',
        extensions: { getExtension: () => undefined },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const context = { extensionPath: resolve(__dirname, '../..') }
  try {
    const environment = await boundary.createEnvironment(context)
    // Act
    const prerequisites = await environment.prerequisites()
    // Assert
    assert.equal(prerequisites.ready, false)
    assert.equal(prerequisites.missing.length, 3)
    assert.equal(prerequisites.profiles?.['repository-browser']?.ready, false)
    assert.match(
      prerequisites.profiles?.['repository-browser']?.missing.join(' ') ?? '',
      /Next/,
    )
    assert.match(prerequisites.missing.join('\n'), /ms-vscode.js-debug/)
    assert.match(prerequisites.missing.join('\n'), /codebook.nodeExecutable/)
    assert.match(prerequisites.missing.join('\n'), /codebook.chromeExecutable/)
    await assert.rejects(
      environment.createRuntime(join(directory, 'runtime'), {
        configuration: createConfiguredStudy().configuration,
        configurationHash: createConfiguredStudy().configurationHash,
        descriptor: createConfiguredStudy().descriptor!,
      }),
      /nodeExecutable/,
    )
    environment.dispose()
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=Set Up AI Chat for saved sessions refusing while a Codebook run of this window still holds the development port, then offering node, chrome and adapters once the run is released; fails_when=setup starts beside a live run, the refusal sentence changes or stops naming the folder, or a released run keeps refusing; why_new=savedSessionSetupInputs had no test (Cycle 0070 CRAP gate); seam=the run class and host effects are fakes, the environment's run map and prerequisite decisions are real; no_claim=the saved session server start
test('saved session setup refuses while a Codebook run is live and returns node, chrome and adapters after it is released', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-setup-inputs-'))
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '3.21.13', commit: 'fixture' }),
  )
  const filesystem = await import('node:fs/promises'),
    instances: LiveRun[] = []
  class LiveRun {
    readonly id = `configured-run-${instances.length + 1}`
    readonly activeSessions = new Set<string>()
    readonly evidence = { record(): void {} }
    cleaned = false
    constructor() {
      instances.push(this)
    }
    owner() {
      return false
    }
    addSession(): void {}
    onRequest(): void {}
    onResponse(): void {}
    onEvent(): void {}
    view() {
      return { status: 'ready', cleaned: this.cleaned, snapshots: [] }
    }
    terminated(): void {}
    fail(): void {}
    ownsDevelopmentLock() {
      return undefined
    }
    isCleaning() {
      return false
    }
  }
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': { ConfiguredBrowserRun: LiveRun },
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      'node:fs/promises': { ...filesystem, access: async () => undefined },
      'node:util': {
        promisify: () => async (file: string) => ({
          stdout:
            file === 'node'
              ? JSON.stringify({
                  version: '24.21.0',
                  executable: '/external/node',
                })
              : 'Chrome fixture',
        }),
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (_key: string, fallback: string) => fallback,
          }),
        },
        env: { appRoot: directory, appName: 'Cursor' },
        version: '1.128.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment({
    extensionPath: resolve(__dirname, '../..'),
  })
  context.after(() => environment.dispose())
  const fixture = createConfiguredStudy()
  const definition = configuredDefinitionSchema.parse({
    configuration: fixture.configuration,
    configurationHash: fixture.configurationHash,
    descriptor: fixture.descriptor,
  })
  await environment.createRuntime(join(directory, 'first'), definition)
  // Act
  const whileLive = await environment.savedSessionSetupInputs!()
  instances[0]!.cleaned = true
  const afterRelease = await environment.savedSessionSetupInputs!()
  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(whileLive)), {
    ready: false,
    missing: [
      `A Codebook run is using ${basename(directory)}; stop it before setup.`,
    ],
  })
  assert.equal(afterRelease.ready, true)
  if (!afterRelease.ready) return
  assert.equal(afterRelease.node, '/external/node')
  assert.deepEqual(Object.keys(afterRelease.adapters), [
    'next-dev-webpack',
    'vite-dev',
    'react-scripts-dev',
    'expo-web-dev',
    'static-page',
  ])
})

// Value: protects=Set Up AI Chat for saved sessions naming the missing Node and Chrome settings instead of starting setup; fails_when=setup reports ready or loses the missing list when Node or Chrome is not configured; why_new=the not-ready branch of savedSessionSetupInputs had no test (Cycle 0070 CRAP gate); seam=the editor and its settings are fakes, the prerequisite decisions are real; no_claim=the host's settings UI
test('saved session setup returns the missing Node and Chrome settings when they are not configured', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-setup-missing-'))
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '1.138.0', commit: 'fixture' }),
  )
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: () => join(directory, 'absent-executable'),
          }),
        },
        env: { appRoot: directory, appName: 'Visual Studio Code' },
        version: '1.138.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment({
    extensionPath: resolve(__dirname, '../..'),
  })
  context.after(() => environment.dispose())
  // Act
  const inputs = await environment.savedSessionSetupInputs!()
  // Assert
  assert.equal(inputs.ready, false)
  if (inputs.ready) return
  assert.match(inputs.missing.join('\n'), /codebook.nodeExecutable/)
  assert.match(inputs.missing.join('\n'), /codebook.chromeExecutable/)
})

// protects=codebook_status: a listed Vite app reads not ready while Chrome is missing, as a Next app does; fails_when=packages[] of vite-dev keeps the app-only ready while the shared prerequisites have a gap; no_claim=a managed run in the way (the same check() joins its sentences)
test('a listed Vite app reads not ready with the shared Chrome gap', async (context) => {
  // Arrange
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-vite-status-')),
  )
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
  )
  await mkdir(join(directory, 'dist'))
  await writeFile(
    join(directory, 'dist/build.json'),
    JSON.stringify({
      revision: 'fixture',
      dirty: false,
      sourceHash: 'fixture',
    }),
  )
  await mkdir(join(directory, 'apps/web/node_modules/vite'), {
    recursive: true,
  })
  await writeFile(
    join(directory, 'apps/web/package.json'),
    JSON.stringify({
      name: 'web',
      devDependencies: { vite: '^8.3.5' },
      scripts: { dev: 'vite' },
    }),
  )
  await writeFile(
    join(directory, 'apps/web/node_modules/vite/package.json'),
    JSON.stringify({
      name: 'vite',
      version: '8.3.5',
      type: 'module',
      exports: {
        '.': { import: './index.mjs' },
        './package.json': './package.json',
      },
    }),
  )
  await writeFile(
    join(directory, 'apps/web/node_modules/vite/index.mjs'),
    'export {}\n',
  )
  await execFileAsync('git', ['init', '--quiet', directory])
  await execFileAsync('git', ['add', '--', 'apps/web/package.json'], {
    cwd: directory,
  })
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (key: string, fallback: string) =>
              key === 'chromeExecutable'
                ? join(directory, 'no-such-chrome')
                : fallback,
          }),
        },
        env: {
          appRoot: directory,
          appName: 'Visual Studio Code',
          remoteName: '',
        },
        version: '1.140.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment({
    extensionPath: directory,
  })
  context.after(() => environment.dispose())
  // Act
  const prerequisites = await environment.prerequisites({
    discoverPackages: true,
  })
  // Assert
  const entry =
    prerequisites.profiles?.['repository-browser']?.adapters?.['vite-dev']
      ?.packages?.[0]
  assert.equal(entry?.packageRoot, 'apps/web')
  assert.equal(entry?.ready, false)
  assert.match(entry?.missing.join(' ') ?? '', /Chrome/i)
})

// Value: protects=a saved-session setup at a declared origin on a machine without a working Chrome fails with the usual prerequisite code and the lookup's own cause; fails_when=the setup throws a plain Error (no PREREQUISITE_MISSING code) or drops the lookup's sentence; no_claim=the throwaway browser check itself
test('a saved session setup at a declared origin without a usable Chrome fails with PREREQUISITE_MISSING', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-setup-chrome-'))
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
  )
  await mkdir(join(directory, 'dist'))
  await writeFile(
    join(directory, 'dist/build.json'),
    JSON.stringify({
      revision: 'fixture',
      dirty: false,
      sourceHash: 'fixture',
    }),
  )
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (key: string, fallback: string) =>
              key === 'chromeExecutable'
                ? join(directory, 'missing-chrome')
                : fallback,
          }),
        },
        env: { appRoot: directory, appName: 'Visual Studio Code' },
        version: '1.140.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment({
    extensionPath: directory,
  })
  context.after(() => environment.dispose())
  // Act
  const failure = await environment
    .startSavedSessionServer?.(
      'next-dev-webpack',
      '/login',
      new AbortController().signal,
      { origin: 'https://app.example.test', upstreamPort: 4310 },
    )
    .then(
      () => undefined,
      (error: unknown) => error,
    )
  // Assert
  assert.equal(
    (failure as { code?: string } | undefined)?.code,
    'PREREQUISITE_MISSING',
  )
  assert.match(String(failure), /codebook\.chromeExecutable/)
})
