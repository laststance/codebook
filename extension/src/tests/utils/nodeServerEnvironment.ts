import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { TestContext } from 'node:test'

import type * as EnvironmentModule from '../../environment'
import * as resolveBunRuntimeModule from '../../utils/resolveBunRuntime'
import type { RunBunProgram } from '../../utils/resolveBunRuntime'
import type { FocusTellingWindow } from '../../utils/untilWindowFocus'

import { loadModule } from './loadModule'
import { removeTestFolder } from './removeTestFolder'
import { RUST_TEST_ENVIRONMENT_STUBS } from './rustTestEnvironmentStubs'

/**
 * Creates the real environment over a temporary trusted workspace with a fake editor, whose node-server machine check answers the given gaps, so a test reads what `prerequisites()` and the confirmation hook do without a real `lsof` or `ps`.
 * @param context - The test, which removes the folder and disposes the environment when it ends.
 * @param options - The machine gaps the stubbed check reports, and the answers of the editor's modal question.
 * @returns The environment, and the modal questions the editor was asked.
 * @example const { environment } = await createEnvironmentWith(context, { gaps: [] })
 */
export async function createEnvironmentWith(
  context: TestContext,
  options: {
    gaps: string[]
    modalChoice?: string | undefined
    /** Tells whether the fake editor's window has the focus; without it the editor tells nothing about its focus. */
    focus?: FocusTellingWindow
    /** What the Chrome executable prints for `--version`; an old, unsupported Chrome by default. */
    chromeVersionText?: string
    /** Runs Chrome in place of the fixture that prints {@link chromeVersionText}, for a Chrome that is slow or broken. */
    chromeProgram?: () => Promise<{ stdout: string }>
    /** Whether the bundled JavaScript Debugger is enabled in the fake editor; enabled by default. */
    jsDebugEnabled?: boolean
    /** Whether no external Node executable resolves, as on a machine without Node; one resolves by default. */
    nodeUnavailable?: boolean
    /** The version the fake external Node reports; 24.22.1 by default. */
    externalNodeVersion?: string
    /** Whether the package manager status read fails, as an unforeseen repository file could make it; it succeeds by default. */
    packageManagerStatusFails?: boolean
    /** Answers for the Bun the bun-test readiness asks, in place of a real Bun; the real program reader by default. */
    bunProgram?: RunBunProgram
    /** The rust-test modules the environment loads in place of the editor-bound ones ({@link RUST_TEST_ENVIRONMENT_STUBS} by default), so a test can count the debug adapter host and the toolchain probes. */
    rustTestModules?: Record<string, unknown>
  },
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-server-env-'))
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
  const questions: unknown[][] = []
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../../environment.js'),
    {
      './configuredBrowserRun': {},
      ...(options.rustTestModules ?? RUST_TEST_ENVIRONMENT_STUBS),
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => {
          if (options.nodeUnavailable) throw new Error('no node')
          return '/external/node'
        },
        resolveExternalNode: async () => {
          if (options.nodeUnavailable) throw new Error('no node')
          return {
            executable: '/external/node',
            version: options.externalNodeVersion ?? '24.22.1',
          }
        },
      },
      ...(options.packageManagerStatusFails
        ? {
            './utils/describeRepositoryPackageManager': {
              describeRepositoryPackageManager: async () => {
                throw new Error('status read failed')
              },
            },
          }
        : {}),
      './utils/nodeServerMachineGaps': {
        nodeServerMachineGaps: async () => options.gaps,
      },
      ...(options.bunProgram
        ? {
            './utils/resolveBunRuntime': {
              ...resolveBunRuntimeModule,
              runBunProgram: options.bunProgram,
            },
          }
        : {}),
      './utils/searchRepositoryVitest': {
        searchRepositoryVitest: async () => ({ vitestSearch: 'none' }),
      },
      'node:util': {
        promisify: () =>
          options.chromeProgram ??
          (async () => ({
            stdout: options.chromeVersionText ?? 'Google Chrome 140.0',
          })),
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          textDocuments: [],
          getConfiguration: () => ({
            get: (key: string, fallback: string) =>
              key === 'chromeExecutable' ? chromeExecutable : fallback,
          }),
        },
        window: {
          // Read live: its state changes while a question waits.
          get state() {
            return options.focus?.state
          },
          onDidChangeWindowState: options.focus?.onDidChangeWindowState,
          showWarningMessage: async (...question: unknown[]) => {
            questions.push(question)
            return options.modalChoice
          },
        },
        env: {
          appRoot: directory,
          appName: 'Visual Studio Code',
          remoteName: 'wsl',
        },
        version: '1.140.0',
        extensions: {
          getExtension: () =>
            options.jsDebugEnabled === false ? undefined : {},
        },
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
  return { environment, questions, directory }
}
