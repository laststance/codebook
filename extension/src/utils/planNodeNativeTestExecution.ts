import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { StudyError } from '../errors'
import type { NodeOptionsDeclaration } from '../nodeOptionsSchema'
import {
  NODE_NATIVE_TEST_GLOB_METACHARACTER_PATTERN,
  nodeNativeTestGlobPathRefusalText,
} from '../nodeTestNativeConstants'

import { isMissingEntryError } from './isMissingEntryError'
import { repositoryPosixPath } from './repositoryPosixPath'
import {
  resolveNodeOptions,
  type ResolvedNodeOptions,
} from './resolveNodeOptions'
import { runUnderAbortSignal } from './runUnderAbortSignal'

/** The plan's facts added beside an `adapter: "node-native"` configuration in the run manifest; repository-relative POSIX paths only. */
export type NodeNativeTestExecutionSummary = {
  runner: 'node-native'
  /** The folder `node --test` runs in, `.` at the opened repository root. */
  workingFolder: string
  /** The declared start options of Node in the words of the command ({@link nodeOptionWords}); absent without `nodeOptions`. */
  nodeOptions?: string[]
}

/** How one cited test of an `adapter: "node-native"` run executes, computed before the run's history begins and re-verified before launch ({@link prepareNodeNativeTestLaunch}). */
export type NodeNativeTestExecutionPlan = {
  runner: 'node-native'
  /** Canonical real folder `node --test` runs in. */
  workingFolder: string
  /** Canonical real path of the cited test file inside the repository root. */
  testFile: string
  /** Cited test path relative to {@link NodeNativeTestExecutionPlan.workingFolder}, POSIX form with leading `./`, guaranteed free of Node glob metacharacters. */
  testPath: string
  /** The declared start options of Node, checked ({@link resolveNodeOptions}); absent without `nodeOptions`. */
  nodeOptions?: ResolvedNodeOptions
  summary: NodeNativeTestExecutionSummary
}

/** Input to {@link planNodeNativeTestExecution}. */
type NodeNativeTestPlanInput = {
  /** The opened repository's canonical real root. */
  root: string
  /** The cited test file's canonical real path inside `root`. */
  testFile: string
  /** The declared start options of Node and the reader of the external Node executable that resolves them; it is read only for a run that declares them. */
  nodeOptions?: {
    declared: NodeOptionsDeclaration
    readNode: () => Promise<string>
  }
  /** Optional cancellation signal ending filesystem lookups promptly on Stop. */
  signal?: AbortSignal
}

/**
 * Checks whether `path` resolves to a regular file while respecting `signal`, treating only `ENOENT` and `ENOTDIR` as absence and propagating all other filesystem errors.
 * Called by {@link findNodeNativeTestWorkingFolder}.
 *
 * @param path - Candidate `package.json` path.
 * @param signal - Abort signal cancelling the lookup.
 * @returns `true` for a regular file (following symlinks as Node does); `false` for `ENOENT`/`ENOTDIR` or non-regular entries.
 * @throws When `signal` aborts or `stat` fails with a non-missing filesystem error (such as `EIO` or `EACCES`).
 * @example await isRegularFileAt('/repo/package.json', signal) // => true
 */
async function isRegularFileAt(
  path: string,
  signal: AbortSignal,
): Promise<boolean> {
  const entry = await runUnderAbortSignal(
    () =>
      stat(path).catch((error: unknown) => {
        // Only absence errors mean no package.json stands here; EIO/EACCES must propagate instead of silently climbing to a parent package.
        if (isMissingEntryError(error)) return undefined
        throw error
      }),
    signal,
  )
  return entry?.isFile() === true
}

/**
 * Finds the working folder where a package's own `node --test` runs: the nearest directory at or above `testFile` inside `root` holding a `package.json`, falling back to `root`.
 *
 * Why it exists: Node resolves package `"type": "module"`, `"imports"` subpath aliases, and relative fixture paths from the package folder.
 * Called by {@link planNodeNativeTestExecution} before the run's history begins and by {@link verifyNodeNativeTestWorkingFolder} before launch.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical real path of the cited test file inside `root`.
 * @param signal - Optional abort signal.
 * @returns Canonical real path of the working folder.
 * @throws When the walk reaches the filesystem root without meeting `root`, or when `signal` aborts.
 * @example
 * ```ts
 * await findNodeNativeTestWorkingFolder('/repo', '/repo/scripts/verify.test.mjs') // => '/repo'
 * ```
 */
export async function findNodeNativeTestWorkingFolder(
  root: string,
  testFile: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<string> {
  signal.throwIfAborted()
  let folder = dirname(testFile)
  while (
    folder !== root &&
    !(await isRegularFileAt(join(folder, 'package.json'), signal))
  ) {
    const parent = dirname(folder)
    // Defensive guard: testFile is verified inside root, so the walk always reaches root first.
    if (parent === folder)
      throw new Error(
        'node-test looked for a package above a test file outside the opened repository.',
      )
    folder = parent
  }
  return folder
}

/**
 * Refuses a working-folder-relative `node --test` positional path that contains Node glob metacharacters (`*`, `?`, `[`, `]`, `\`, `{`, `}`) or extglob starters (`!(`, `+(`, `@(`).
 *
 * Why it exists: Node 24's `node --test` expands positional arguments as minimatch globs with extglobs enabled and does not interpret backslash escapes as literal characters, so such paths can execute unverified sibling files or match zero tests.
 * Called by {@link planNodeNativeTestExecution}, {@link prepareNodeNativeTestLaunch}, and {@link buildNodeNativeTestArgs}.
 *
 * @param testPath - Working-folder-relative POSIX test path (for example `./scripts/rate.test.mts`).
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} worded by {@link nodeNativeTestGlobPathRefusalText}.
 * @example
 * ```ts
 * assertLiteralNodeNativeTestPath('./scripts/rate.test.mts') // resolves normally
 * assertLiteralNodeNativeTestPath('./app/[id]/route.test.mjs') // throws INVALID_CONFIGURATION
 * ```
 */
export function assertLiteralNodeNativeTestPath(testPath: string): void {
  if (NODE_NATIVE_TEST_GLOB_METACHARACTER_PATTERN.test(testPath))
    throw new StudyError(
      'INVALID_CONFIGURATION',
      nodeNativeTestGlobPathRefusalText(testPath),
    )
}

/**
 * Checks the declared Node options of a planned `node --test` run in its working folder, so a refusal leaves no history behind.
 * Called by {@link planNodeNativeTestExecution}.
 *
 * @param input - The plan's input.
 * @param workingFolder - The real folder the test will run in.
 * @returns The checked options, or `undefined` for a run that declares none.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} naming the option that cannot be used.
 * @example await resolvePlannedNodeOptions({ root: '/repo', testFile, nodeOptions: { declared: { imports: ['tsx'] }, readNode } }, '/repo/packages/a')
 */
async function resolvePlannedNodeOptions(
  input: NodeNativeTestPlanInput,
  workingFolder: string,
): Promise<ResolvedNodeOptions | undefined> {
  const { nodeOptions, root, signal } = input
  if (!nodeOptions) return undefined
  return resolveNodeOptions(
    {
      node: await nodeOptions.readNode(),
      workspace: root,
      folder: workingFolder,
      nodeOptions: nodeOptions.declared,
      ...(signal ? { signal } : {}),
    },
    (problem) =>
      new StudyError(
        'INVALID_CONFIGURATION',
        `node-test preparation refused: nodeOptions ${problem}.`,
      ),
  )
}

/**
 * Plans one `adapter: "node-native"` (`node --test`) execution: locates the nearest package working folder up to the opened root and checks that the working-folder-relative test path has no Node glob metacharacters.
 *
 * Why it exists: `node --test` needs only external Node 24+ and the verified test file; freezing the working folder and relative `./` path before the run's history starts keeps pre-history checks and pre-launch checks consistent and isolates ancestor directories containing brackets.
 * Called by the study environment during `node-test` preparation for `adapter: "node-native"`.
 *
 * @param input - Repository root, canonical test file path, declared Node options, and optional abort signal.
 * @returns The frozen {@link NodeNativeTestExecutionPlan}.
 * @throws When `signal` aborts, `testFile` lies outside `root`, the working-folder-relative path contains glob metacharacters, or a declared Node option cannot be used.
 * @example
 * ```ts
 * await planNodeNativeTestExecution({ root: '/repo', testFile: '/repo/scripts/rate.test.mts' })
 * // => { runner: 'node-native', workingFolder: '/repo', testFile: '/repo/scripts/rate.test.mts', testPath: './scripts/rate.test.mts', summary: { runner: 'node-native', workingFolder: '.' } }
 * ```
 */
export async function planNodeNativeTestExecution(
  input: NodeNativeTestPlanInput,
): Promise<NodeNativeTestExecutionPlan> {
  const workingFolder = await findNodeNativeTestWorkingFolder(
    input.root,
    input.testFile,
    input.signal,
  )
  const testPath = `./${repositoryPosixPath(workingFolder, input.testFile)}`
  assertLiteralNodeNativeTestPath(testPath)
  const nodeOptions = await resolvePlannedNodeOptions(input, workingFolder)
  return {
    runner: 'node-native',
    workingFolder,
    testFile: input.testFile,
    testPath,
    ...(nodeOptions ? { nodeOptions } : {}),
    summary: {
      runner: 'node-native',
      workingFolder: repositoryPosixPath(input.root, workingFolder),
      ...(nodeOptions ? { nodeOptions: nodeOptions.words } : {}),
    },
  }
}
