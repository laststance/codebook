import { StudyError } from '../errors'
import type { SwiftTools } from '../swiftTestRuntimeTypes'

import type { BuildSpawner } from './buildProcessTypes'
import {
  probeSwiftToolchain,
  type ResolveSwiftToolchainDependencies,
} from './resolveSwiftToolchain'

/**
 * Probes the developer tools again when a `swift-test` run prepares, so a run never starts on tools that went away since the last `codebook_status`.
 * Called by {@link OwnedSwiftTestRun} first.
 * @param input - The workspace, the run's signal and spawner, and a test's stand-ins.
 * @returns The tools and their versions.
 * @throws `SWIFT_TEST_FAILED` with `developer-mode-disabled`; `PREREQUISITE_MISSING` with every other sentence of the probe.
 * @example await checkProbedSwiftToolchain({ workspace: '/repo', signal, spawner }) // => { tools: { developerDirectory, lldbDap }, versions: { swiftVersion: 'Apple Swift version 6.4.4 (…)' } }
 */
export async function checkProbedSwiftToolchain(input: {
  workspace: string
  signal: AbortSignal
  spawner: BuildSpawner
  toolchainDeps?: ResolveSwiftToolchainDependencies
}): Promise<{
  tools: SwiftTools
  versions: { swiftVersion?: string; lldbDapVersion?: string }
}> {
  const status = await probeSwiftToolchain(input.workspace, input.signal, {
    ...input.toolchainDeps,
    spawner: input.spawner,
  })
  if (status.developerMode === 'disabled')
    throw new StudyError(
      'SWIFT_TEST_FAILED',
      status.missing.join(' '),
      undefined,
      undefined,
      undefined,
      { reason: 'developer-mode-disabled', sideEffects: 'none' },
    )
  if (!status.ready || !status.tools)
    throw new StudyError('PREREQUISITE_MISSING', status.missing.join(' '))
  return {
    tools: status.tools,
    versions: {
      swiftVersion: status.swiftVersion,
      lldbDapVersion: status.lldbDapVersion,
    },
  }
}
