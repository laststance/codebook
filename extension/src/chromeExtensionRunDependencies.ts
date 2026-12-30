import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { join } from 'node:path'

import * as vscode from 'vscode'

import { createChromeExtensionActionExecutor } from './chromeExtensionActionExecutor'
import {
  CHROME_EXTENSION_SESSION_NAME_PREFIX,
  CHROME_EXTENSION_WORKER_HOST_SESSION_SUFFIX,
  EXTENSION_BUILD_FOLDER_PREFIX,
} from './constants'
import type { ExtensionServerParts } from './extensionApiServer'
import { prepareExtensionSource } from './extensionSource'
import { OwnedApiServer } from './ownedApiServer'
import type { ChromeExtensionRunDependencies } from './ownedChromeExtensionRun'
import { resolveChromeExtensionRun } from './resolveChromeExtensionRun'
import { launchOwnedExtensionBrowser } from './runtimeSupport/ownedExtensionBrowser'
import { collectApiEnvFileValues } from './utils/collectApiEnvFileValues'
import { createExtensionSourceCheck } from './utils/createExtensionSourceCheck'
import { currentStorageOwner } from './utils/currentStorageOwner'
import type { ExtensionBuildNode } from './utils/extensionBuildTypes'
import { hasLearnerBreakpointOn } from './utils/hasLearnerBreakpointOn'
import { readProcessStart } from './utils/readProcessStart'
import { removeWithoutFollowing } from './utils/removeWithoutFollowing'
import { REAL_DEADLINE_TIMERS } from './utils/slotDeadline'
import { startContentScriptHostServer } from './utils/startContentScriptHostServer'
import { withEachLine } from './utils/withEachLine'
import { withParsedUrlSpellings } from './utils/withParsedUrlSpellings'
import { createVscodeChromeExtensionDebugger } from './vscodeChromeExtensionDebugger'
import { createVscodeNodeServerDebugger } from './vscodeNodeServerDebugger'

/**
 * Assembles the product's dependencies of a chrome-extension run: the pre-launch checks, the real owned Chrome launch, the editor-backed debugger, the action executor, the source check over the editor's open documents and the watch on the run's root debug session.
 * Called by the environment's `createChromeExtensionRun` hook for each run; tests of the run pass fakes to {@link createOwnedChromeExtensionRun} instead.
 * @param input - The opened repository's folder, the resolved Chrome executable, the folder that holds the run's profile and, for the adapters that build, how to find the external Node the build runs with.
 * @returns The dependencies for {@link createOwnedChromeExtensionRun}.
 * @example
 * createOwnedChromeExtensionRun({ ...runInput, workspace, dependencies: createProductChromeExtensionRunDependencies({ workspace, chromeExecutable, profileRoot }) })
 */
export function createProductChromeExtensionRunDependencies(input: {
  workspace: string
  chromeExecutable: string
  profileRoot: string
  /** Finds the external Node a build runs with; `undefined` when none resolves (the build then refuses by name). */
  resolveBuildNode?: () => Promise<ExtensionBuildNode>
  /** What the extension's own server needs of the environment; without it a run that declares one is refused. */
  server?: Pick<ExtensionServerParts, 'rememberProcess' | 'forgetProcess'> & {
    /** Finds the external Node that the server runs with, and refuses by name without one. */
    resolveNode(): Promise<ExtensionServerParts['node']>
  }
}): ChromeExtensionRunDependencies {
  return {
    clock: { now: () => performance.now(), set: REAL_DEADLINE_TIMERS.set },
    resolveRun: resolveChromeExtensionRun,
    prepareSource: async (request) => {
      // The folder for WXT's output is made owner-only beside the test profiles and reached by its real path, which the build's source maps are relative to.
      await mkdir(input.profileRoot, { recursive: true, mode: 0o700 })
      const folder = await realpath(
        await mkdtemp(join(input.profileRoot, EXTENSION_BUILD_FOLDER_PREFIX)),
      )
      const dispose = (): Promise<void> => removeWithoutFollowing(folder)
      try {
        const source = await prepareExtensionSource({
          repositoryRoot: request.repositoryRoot,
          configuration: request.configuration,
          privateFolder: folder,
          // An extension that is loaded as it is needs no Node.
          node:
            request.configuration.adapter === 'chrome-mv3-unpacked'
              ? undefined
              : await input.resolveBuildNode?.(),
          signal: request.signal,
          onBuilding: request.onBuilding,
        })
        return { source, dispose }
      } catch (error) {
        await dispose().catch(() => undefined)
        throw error
      }
    },
    launchBrowser: (options) => launchOwnedExtensionBrowser(options),
    startHostPageServer: (hostPage) => startContentScriptHostServer(hostPage),
    createDebugger: createVscodeChromeExtensionDebugger,
    ...(input.server && {
      createServerParts: serverPartsOf(input.workspace, input.server),
    }),
    createExecutor: createChromeExtensionActionExecutor,
    createSourceCheck: (run) =>
      createExtensionSourceCheck({
        pinnedHashes: run.pinnedHashes,
        workspace: input.workspace,
        documents: () => vscode.workspace.textDocuments,
      }),
    watchDebugSessionEnd: (runId, listener) =>
      vscode.debug.onDidTerminateDebugSession((session) => {
        // Either root attach (primary surface or secondary worker helper) ending ends the run.
        const primaryName = `${CHROME_EXTENSION_SESSION_NAME_PREFIX}${runId}`
        const helperName = `${primaryName}${CHROME_EXTENSION_WORKER_HOST_SESSION_SUFFIX}`
        if (
          session.parentSession === undefined &&
          (session.configuration.name === primaryName ||
            session.configuration.name === helperName)
        )
          listener()
      }),
    chromeExecutable: input.chromeExecutable,
    profileRoot: input.profileRoot,
    readOwner: () => currentStorageOwner(),
  }
}

/** Makes what a run starts its extension's own server with. */
function serverPartsOf(
  workspace: string,
  server: NonNullable<
    Parameters<typeof createProductChromeExtensionRunDependencies>[0]['server']
  >,
): () => Promise<ExtensionServerParts> {
  return async () => ({
    check: (request) => OwnedApiServer.check(request),
    createDebugger: createVscodeNodeServerDebugger,
    node: await server.resolveNode(),
    readEnvironmentValues: async (packageRoot) =>
      withEachLine(
        withParsedUrlSpellings(
          await collectApiEnvFileValues([
            join(workspace, packageRoot),
            workspace,
          ]),
        ),
      ),
    readProcessStart: (pid) => readProcessStart(pid),
    hasLearnerBreakpointOn: (place) =>
      hasLearnerBreakpointOn(vscode.debug.breakpoints, place),
    rememberProcess: (record): Promise<void> => server.rememberProcess(record),
    forgetProcess: (runId): Promise<void> => server.forgetProcess(runId),
  })
}
