import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

import { RUST_TOOLCHAIN_VERSION_LINE_MAX_CHARS } from '../constants'
import type { MacDeveloperModeState } from '../rustTestRuntimeTypes'
import type { SwiftToolchainStatus } from '../swiftTestRuntimeTypes'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildSwiftEnvironment } from './buildSwiftEnvironment'
import { isInsideFolder } from './isInsideFolder'
import { listTrackedFiles } from './listTrackedFiles'
import {
  checkMacDeveloperMode,
  createToolProbe,
  developerModeDisabledSentence,
  firstLineOf,
  lldbDapVersionOf,
  toolTimedOutSentence,
  type ToolProbe,
} from './lldbToolProbe'

/** Dependencies injectable into {@link probeSwiftToolchain}. */
export type ResolveSwiftToolchainDependencies = {
  probe?: ToolProbe
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** Says whether the workspace tracks a `.swift` file. */
  hasSwiftSources?: (workspace: string) => Promise<boolean>
  /** Resolves a path to its real one. */
  canonicalizePath?: (path: string) => Promise<string>
  spawner?: BuildSpawner
  clock?: BuildClock
}

/** The programs of one developer directory a run needs: the compiler, the C compiler that builds Codebook's recorder, and the debugger. */
const SWIFT_TOOL_NAMES = ['swiftc', 'clang', 'lldb-dap'] as const
type SwiftToolName = (typeof SWIFT_TOOL_NAMES)[number]

const NOT_MACOS_SENTENCE =
  "Swift test runs need macOS: this version of Codebook builds and debugs Swift with Apple's developer tools."
const NO_SWIFT_SOURCES_SENTENCE = 'The opened repository tracks no .swift file.'
const NO_DEVELOPER_TOOLS_SENTENCE =
  'Install Xcode or its Command Line Tools (`xcode-select --install`) so `swiftc` and `lldb-dap` are available.'

/** Looks for a tracked `.swift` file; a folder Git cannot list has none Codebook could cite. */
async function tracksSwiftSources(workspace: string): Promise<boolean> {
  const files = await listTrackedFiles(workspace, workspace).catch(() => [])
  return files.some((file) => file.endsWith('.swift'))
}

/**
 * Answers the status that needs no tool probe: another system than macOS, and a repository without Swift, so a JavaScript project costs no developer-tool process.
 * Called by {@link probeSwiftToolchain} first.
 * @returns The status, or `undefined` when the tools must be probed.
 * @example await statusWithoutProbing('/repo', 'linux', hasSwift) // => { ready: false, missing: ['Swift test runs need macOS: …'] }
 */
async function statusWithoutProbing(
  workspace: string,
  platform: NodeJS.Platform,
  hasSwiftSources: (workspace: string) => Promise<boolean>,
): Promise<SwiftToolchainStatus | undefined> {
  if (platform !== 'darwin')
    return { ready: false, missing: [NOT_MACOS_SENTENCE] }
  if (await hasSwiftSources(workspace)) return undefined
  return {
    ready: false,
    missing: [NO_SWIFT_SOURCES_SENTENCE],
    hasSwiftSources: false,
  }
}

/**
 * Finds the tools with `xcrun --find`, each only when it lies in the selected developer directory: a debugger of another Xcode reads the wrong debug information.
 * Called by {@link probeTools}; `xcrun` runs only once `xcode-select -p` named a folder, because without developer tools it opens an install dialog.
 * @returns Each tool's path under its own name and the file behind it, or `undefined` for one that is missing or lies elsewhere. `swiftc` is a link to a program that acts by the name it was called by.
 * @example (await findTools(probe, '/tmp/x', '/Library/Developer/CommandLineTools', realpath)).swiftc // => { path: '/Library/…/swiftc', canonical: '/Library/…/swift-frontend' }
 */
async function findTools(
  probe: ToolProbe,
  folder: string,
  developerDirectory: string,
  canonicalizePath: (path: string) => Promise<string>,
): Promise<
  Partial<Record<SwiftToolName, { path: string; canonical: string }>>
> {
  const found = await Promise.all(
    SWIFT_TOOL_NAMES.map(async (name) => {
      const answer = await probe('/usr/bin/xcrun', ['--find', name], folder)
      const path = firstLineOf(answer.stdout)
      if (!answer.ok || !isAbsolute(path)) return []
      const canonical = await canonicalizePath(path).catch(() => path)
      return isInsideFolder(developerDirectory, canonical)
        ? [[name, { path, canonical }] as const]
        : []
    }),
  )
  return Object.fromEntries(found.flat())
}

/** The compiler's own version out of `swiftc --version`, whose first line can start with the driver's. */
function swiftVersionOf(stdout: string): string {
  return (
    /Apple Swift version [^\n]+/.exec(stdout)?.[0].trim() ?? firstLineOf(stdout)
  )
}

/**
 * Reads one tool's version.
 * @returns The version, or the sentence why there is none (a busy machine is no missing tool).
 * @example await versionOf(probe, folder, { name: 'swiftc', path: tools.swiftc.path }, swiftVersionOf) // => { version: 'Apple Swift version 6.4.4 (…)' }
 */
async function versionOf(
  probe: ToolProbe,
  folder: string,
  { name, path }: { name: string; path: string },
  readVersion: (stdout: string) => string,
): Promise<{ version: string } | { missing: string }> {
  const answer = await probe(path, ['--version'], folder)
  const version = readVersion(answer.stdout)
  if (
    answer.ok &&
    version.length > 0 &&
    version.length <= RUST_TOOLCHAIN_VERSION_LINE_MAX_CHARS
  )
    return { version }
  return {
    missing: answer.timedOut
      ? toolTimedOutSentence(name)
      : `\`${name} --version\` failed. ${NO_DEVELOPER_TOOLS_SENTENCE}`,
  }
}

/**
 * Lists what keeps the tools from being used, one sentence each.
 * @example missingOf({ missing: [] }, 'disabled') // => ['macOS Developer Mode is disabled …']
 */
function missingOf(
  versions: ReadonlyArray<{ version: string } | { missing: string }>,
  developerMode: MacDeveloperModeState,
): string[] {
  return [
    ...versions.flatMap((read) => ('missing' in read ? [read.missing] : [])),
    ...(developerMode === 'disabled'
      ? [developerModeDisabledSentence('Swift')]
      : []),
  ]
}

/**
 * Probes the selected developer directory, its three tools, their versions and Developer Mode.
 * Called by {@link probeSwiftToolchain} with a folder of its own.
 * @returns The whole status of a macOS repository with Swift files.
 * @example await probeTools(probe, '/tmp/codebook-swift-probe-x', realpath) // => { ready: true, missing: [], swiftVersion: 'Apple Swift version 6.4.4 (…)', … }
 */
async function probeTools(
  probe: ToolProbe,
  folder: string,
  canonicalizePath: (path: string) => Promise<string>,
): Promise<SwiftToolchainStatus> {
  const selected = await probe('/usr/bin/xcode-select', ['-p'], folder)
  const selectedFolder = firstLineOf(selected.stdout)
  if (!selected.ok || !isAbsolute(selectedFolder))
    return {
      ready: false,
      missing: [NO_DEVELOPER_TOOLS_SENTENCE],
      hasSwiftSources: true,
    }
  const developerDirectory = await canonicalizePath(selectedFolder).catch(
    () => selectedFolder,
  )
  const tools = await findTools(
    probe,
    folder,
    developerDirectory,
    canonicalizePath,
  )
  const lldbDap = tools['lldb-dap']?.canonical
  if (!tools.swiftc || !tools.clang || !lldbDap) {
    const absent = SWIFT_TOOL_NAMES.filter((name) => !tools[name])
    return {
      ready: false,
      missing: [
        `The selected developer directory (\`xcode-select -p\`) holds no ${absent.map((name) => `\`${name}\``).join(', ')}. ${NO_DEVELOPER_TOOLS_SENTENCE}`,
      ],
      hasSwiftSources: true,
    }
  }
  const [swift, debuggerVersion, developerMode] = await Promise.all([
    versionOf(
      probe,
      folder,
      { name: 'swiftc', path: tools.swiftc.path },
      swiftVersionOf,
    ),
    versionOf(
      probe,
      folder,
      { name: 'lldb-dap', path: lldbDap },
      lldbDapVersionOf,
    ),
    checkMacDeveloperMode(probe, folder),
  ])
  const missing = missingOf([swift, debuggerVersion], developerMode)
  return {
    ready: missing.length === 0,
    missing,
    hasSwiftSources: true,
    developerMode,
    ...('version' in swift ? { swiftVersion: swift.version } : {}),
    ...('version' in debuggerVersion
      ? { lldbDapVersion: debuggerVersion.version }
      : {}),
    tools: {
      developerDirectory,
      toolchain: dirname(dirname(tools.swiftc.path)),
      lldbDap,
    },
  }
}

/**
 * Probes what a `swift-test` run needs, running nothing of the repository: macOS, a tracked `.swift` file, `swiftc`, `clang` and `lldb-dap` of one developer directory, and Developer Mode.
 *
 * Why it exists: `codebook_status` must say whether a Swift test can be debugged here, and a run must use the compiler and the debugger of one toolchain.
 * Called by `createEnvironment` for `codebook_status` and by {@link OwnedSwiftTestRun} before it plans.
 *
 * @param workspace - The opened repository's root.
 * @param signal - Ends the probes when the caller cancels.
 * @param deps - Stand-ins for tests.
 * @returns The status; the tools only when all three were found.
 * @example
 * ```ts
 * const status = await probeSwiftToolchain('/repo')
 * // => { ready: true, missing: [], swiftVersion: 'Apple Swift version 6.4.4 (…)', … }
 * ```
 */
export async function probeSwiftToolchain(
  workspace: string,
  signal: AbortSignal = new AbortController().signal,
  deps: ResolveSwiftToolchainDependencies = {},
): Promise<SwiftToolchainStatus> {
  const answered = await statusWithoutProbing(
    workspace,
    deps.platform ?? process.platform,
    deps.hasSwiftSources ?? tracksSwiftSources,
  )
  if (answered) return answered
  // The tools run in an empty folder, so no file of the repository can change their answer.
  const folder = await mkdtemp(join(tmpdir(), 'codebook-swift-probe-'))
  try {
    return await probeTools(
      deps.probe ??
        createToolProbe(
          buildSwiftEnvironment(deps.env ?? process.env),
          signal,
          deps.spawner,
          deps.clock,
        ),
      folder,
      deps.canonicalizePath ?? realpath,
    )
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}
