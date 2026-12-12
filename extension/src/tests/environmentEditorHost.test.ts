import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import type * as EnvironmentModule from '../environment'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { RUST_TEST_ENVIRONMENT_STUBS } from './utils/rustTestEnvironmentStubs'

/**
 * Loads the real environment as the editor with the given application name and URI scheme would run it, on a temporary folder that stands in for the opened repository and the editor's install.
 * @param context - The test, which removes the folder and disposes the environment afterwards.
 * @param env - The `appName` and `uriScheme` the editor reports.
 * @returns The environment the window creates.
 * @example const environment = await environmentOf(context, { appName: 'Antigravity IDE', uriScheme: 'antigravity-ide' })
 */
async function environmentOf(
  context: TestContext,
  env: { appName: string; uriScheme: string },
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-editor-host-'))
  context.after(() => removeTestFolder(directory))
  await writeFile(
    join(directory, 'product.json'),
    JSON.stringify({ version: '1.107.0', commit: 'fixture' }),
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
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (_key: string, fallback: string) => fallback,
          }),
        },
        env: { appRoot: directory, remoteName: '', ...env },
        version: '1.107.0',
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
  return environment
}

// Value: protects=the host `codebook_status` hands the agent names the editor, so an agent in Antigravity learns it works in Antigravity and not in VS Code, while `id` stays `vscode` because Antigravity's browser and layout paths are VS Code's; fails_when=an Antigravity window reports `editor` as `vscode` (the Copilot sentences come back) or reports `id` as anything but `vscode` (the layout paths treat it as another editor); no_claim=a real Antigravity window; the editor's `vscode.env` and install folder are stand-ins that carry the values Issue 412's experiment E1 read
test('the environment of an Antigravity window names Antigravity as its editor and keeps VS Code as its host id', async (context) => {
  // Arrange / Act
  const environment = await environmentOf(context, {
    appName: 'Antigravity IDE',
    uriScheme: 'antigravity-ide',
  })
  // Assert
  assert.equal(environment.host.editor, 'antigravity')
  assert.equal(environment.host.id, 'vscode')
  assert.equal(environment.host.apiVersion, '1.107.0')
})

// Value: protects=the editors that already worked keep their host id (`cursor` selects Cursor's browser and layout paths) and now also say who they are; fails_when=Cursor reports host id `vscode`, or VS Code and Devin Desktop report an editor other than their own; no_claim=real windows of those editors
test('the environments of Cursor, Devin Desktop and VS Code windows name their own editor and keep their host id', async (context) => {
  // Arrange / Act
  const cursor = await environmentOf(context, {
    appName: 'Cursor',
    uriScheme: 'cursor',
  })
  const devin = await environmentOf(context, {
    appName: 'Devin',
    uriScheme: 'devin',
  })
  const code = await environmentOf(context, {
    appName: 'Visual Studio Code',
    uriScheme: 'vscode',
  })
  // Assert
  assert.deepEqual(
    [cursor, devin, code].map(({ host }) => [host.id, host.editor]),
    [
      ['cursor', 'cursor'],
      ['vscode', 'devin'],
      ['vscode', 'vscode'],
    ],
  )
})
