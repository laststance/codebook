import {
  access,
  constants as fsConstants,
  readdir,
  stat,
} from 'node:fs/promises'
import { basename, join } from 'node:path'

import { z } from 'zod'

import {
  MILLISECONDS_PER_SECOND,
  SWIFT_COMMAND_MAX_LINE_BYTES,
  SWIFT_COMMAND_MAX_STDOUT_BYTES,
  SWIFT_PACKAGE_BUILD_SILENCE_TIMEOUT_MS,
  SWIFT_PACKAGE_BUILD_TIMEOUT_MS,
  SWIFT_PACKAGE_QUERY_TIMEOUT_MS,
} from '../constants'
import type { StudyError } from '../errors'
import type { SwiftTools } from '../swiftTestRuntimeTypes'

import { assertSwiftSourcesUnchanged } from './assertSwiftSourcesUnchanged'
import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { closestTestNames } from './closestTestNames'
import {
  createSwiftBuildReader,
  type SwiftBuildReader,
} from './createSwiftBuildReader'
import type { SwiftPackagePlan } from './planSwiftPackageTest'
import { type FileIdentity, readFileIdentity } from './readFileIdentity'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'
import { shortenRustCapturePaths } from './rustRunnerRecordShared'
import { swiftBuildError } from './swiftBuildError'
import { swiftPackageRunner, xctestToolOf } from './swiftPackageRunner'

/** A built test of a package, ready for `codebook-lldb`. */
type BuiltSwiftPackageTest = {
  executable: string
  executableIdentity: FileIdentity
  args: string[]
  /** What the runner needs beside the run's own environment. */
  environment: Record<string, string>
  /** The code under test: the runner loads this file only once it runs. */
  testBundle: { path: string; identity: FileIdentity }
}

/** What {@link buildSwiftPackageTest} needs. */
type BuildSwiftPackageInput = {
  plan: SwiftPackagePlan
  tools: SwiftTools
  /** The environment SwiftPM runs in. */
  environment: Readonly<Record<string, string>>
  signal: AbortSignal
  /** Hears each line of the build, with secrets masked. */
  onLine(line: string): void
}
type BuildSwiftPackageDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
}

/** Runs one SwiftPM command in the package's folder. */
type SwiftPm = (
  args: readonly string[],
  limits?: { timeoutMs: number; silenceMs: number },
) => Promise<{ end: RustCommandEnd; output: SwiftBuildReader; lines: string[] }>

/** A module that a source names and the compiler does not find, in the words of either build system. */
const MISSING_MODULE =
  /(?:no such module|unable to resolve module dependency:) '([^']+)'/
/** The modules of the two test libraries. */
const TEST_LIBRARIES: ReadonlySet<string> = new Set(['XCTest', 'Testing'])

/** The part of `swift package dump-package` that says for which systems a package is made; empty when it says nothing. */
const packageDescriptionSchema = z.object({
  platforms: z.array(z.object({ platformName: z.string() })),
})

/** Binds {@link runRustCommand} to the package's folder, the selected tools and this run. */
function swiftPmOf(
  input: BuildSwiftPackageInput,
  deps: BuildSwiftPackageDependencies,
): SwiftPm {
  return async (args, limits) => {
    const lines: string[] = []
    // Only the build speaks to the learner; the short questions after it answer Codebook.
    const output = createSwiftBuildReader(
      limits ? input.onLine : () => undefined,
    )
    const end = await runRustCommand({
      executable: '/usr/bin/xcrun',
      arguments: ['swift', ...args],
      cwd: input.plan.packageFolder,
      environment: input.environment,
      timeoutMs: limits?.timeoutMs ?? SWIFT_PACKAGE_QUERY_TIMEOUT_MS,
      ...(limits ? { silenceLimitMs: () => limits.silenceMs } : {}),
      signal: input.signal,
      maxLineBytes: SWIFT_COMMAND_MAX_LINE_BYTES,
      maxStdoutBytes: SWIFT_COMMAND_MAX_STDOUT_BYTES,
      onStdoutLine(line) {
        output.readLine(line)
        if (!limits) lines.push(line)
      },
      stderrReader: output.stderr,
      ...deps,
    })
    return { end, output, lines }
  }
}

/** The errors of a command, each without the repository's folder, joined for one sentence. */
function errorsOf(output: SwiftBuildReader, workspace: string): string {
  return output
    .errors()
    .map((line) => shortenRustCapturePaths(line, { workspace, folders: [] }))
    .join(' | ')
}

/**
 * Turns the end of a command that did not come from the command itself into the run's refusal: a cancelled run, a limit, or processes that may be left.
 * @param end - How the command ended.
 * @param command - The command, as the sentence names it.
 * @param output - What it wrote.
 * @param timeoutMs - How long the command was allowed to take in all.
 * @returns The refusal, or `undefined` when the command exited by itself and left nothing.
 */
function interruptionOf(
  end: RustCommandEnd,
  command: string,
  output: SwiftBuildReader,
  timeoutMs: number,
): StudyError | undefined {
  const details = { cleanupConfirmed: end.treeEnded }
  if (end.ending === 'cancelled')
    return swiftBuildError(
      'cancelled',
      `\`${command}\` was cancelled; the test did not run.`,
      details,
    )
  /** The two limits of time a command can cross, by how it then ends. */
  const timeLimits: Partial<
    Record<
      RustCommandEnd['ending'],
      { limit: string; limitMs: number; crossed: string }
    >
  > = {
    timeout: {
      limit: 'whole-build',
      limitMs: timeoutMs,
      crossed: 'did not finish within',
    },
    silent: {
      limit: 'silence',
      limitMs: SWIFT_PACKAGE_BUILD_SILENCE_TIMEOUT_MS,
      crossed: 'wrote nothing for',
    },
  }
  const timeLimit = timeLimits[end.ending]
  if (timeLimit) {
    const { limit, limitMs, crossed } = timeLimit
    const last = output.lastLine()
    return swiftBuildError(
      'timeout',
      `\`${command}\` ${crossed} ${limitMs / MILLISECONDS_PER_SECOND} s, so Codebook ended it; the test did not run.${last ? ` It stood at: ${last}` : ''}`,
      { ...details, limit },
    )
  }
  if (!end.treeEnded)
    return swiftBuildError(
      'cleanup-unconfirmed',
      `Codebook could not confirm that every process of \`${command}\` ended; the test did not run.`,
      details,
    )
  if (end.ending === 'stdout-limit')
    return swiftBuildError(
      'build-error',
      `\`${command}\` wrote more than Codebook reads (${SWIFT_COMMAND_MAX_STDOUT_BYTES} bytes), so Codebook ended it; the test did not run.`,
      details,
    )
  return undefined
}

/**
 * Says why SwiftPM could not build the tests: a test library the selected tools do not have, a package made for another system than macOS, or the compiler's errors.
 * Called by {@link buildSwiftPackageTest} for a build that exited with an error.
 */
async function buildFailureOf(
  input: BuildSwiftPackageInput,
  output: SwiftBuildReader,
  swiftPm: SwiftPm,
): Promise<StudyError> {
  const says = errorsOf(output, input.plan.workspace)
  const quoted = says ? `: ${says}` : '.'
  const missing = output
    .errors()
    .map((line) => MISSING_MODULE.exec(line)?.[1])
    .filter((name) => name !== undefined)
  const library = missing.find((name) => TEST_LIBRARIES.has(name))
  const hasXcode = await access(
    xctestToolOf(input.tools.developerDirectory),
    fsConstants.X_OK,
  ).then(
    () => true,
    () => false,
  )
  if (library && !hasXcode)
    return swiftBuildError(
      'xcode-needed',
      `The package's tests use ${library}, which the selected Command Line Tools do not give to \`swift build\`, so \`swift test\` does not work here either. Ask the learner to install Xcode and to select it (\`xcode-select -s\`). The test did not run.`,
      { module: library },
    )
  const described = await swiftPm(['package', 'dump-package'])
  const platforms = packageDescriptionSchema
    .safeParse(parsedJson(described.lines.join('\n')))
    .data?.platforms.map(({ platformName }) => platformName)
  if (platforms && platforms.length > 0 && !platforms.includes('macos'))
    return swiftBuildError(
      'platform-unsupported',
      `The package is made for ${platforms.join(', ')} and not for macOS, and its tests do not compile for macOS${quoted} Codebook runs a package's tests on this Mac, never in a simulator or on a device. The test did not run.`,
      { platforms },
    )
  return swiftBuildError(
    'build-error',
    `\`swift build --build-tests\` failed${quoted} The test did not run.`,
  )
}

/** Reads a JSON text; `undefined` for any other. */
function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Asks SwiftPM one short question after the build. */
async function answerOf(
  swiftPm: SwiftPm,
  args: readonly string[],
  workspace: string,
): Promise<string[]> {
  const command = `swift ${args.join(' ')}`
  const { end, output, lines } = await swiftPm(args)
  const interruption = interruptionOf(
    end,
    command,
    output,
    SWIFT_PACKAGE_QUERY_TIMEOUT_MS,
  )
  if (interruption) throw interruption
  if (end.exit?.code !== 0) {
    const says = errorsOf(output, workspace)
    throw swiftBuildError(
      'build-error',
      `\`${command}\` failed after the build${says ? `: ${says}` : '.'} The test did not run.`,
    )
  }
  return lines.map((line) => line.trim()).filter((line) => line !== '')
}

/** Refuses a test the package does not have, with the names that come closest. */
function assertTestListed(names: readonly string[], testName: string): void {
  if (names.includes(testName)) return
  // The function's name, without its arguments and without the place that tells two of one name apart.
  const ownName = /([^./`(]+|`[^`]+`)(?:\([^/]*\)(?:\/.*)?)?$/.exec(
    testName,
  )?.[1]
  const candidates = closestTestNames(names, ownName ?? testName)
  throw swiftBuildError(
    'test-not-found',
    candidates.length === 0
      ? 'The package has no tests, so nothing ran.'
      : `The package has no test "${testName}". Use a name as \`swift test list\` prints it, such as: ${candidates.join(', ')}. The test did not run.`,
    { testName, candidates },
  )
}

/**
 * Finds the bundle that holds a test: SwiftPM's newer build system makes one for each test target, the older one makes one for the package.
 * @param productsFolder - The folder of the build's products.
 * @param testName - The test's name, which begins with its target's module.
 * @returns The bundle's executable, or `undefined` when there is none.
 * @example await findBundleExecutable('/repo/.build/debug', 'PriceTests.DiscountTests/testCutsPrice') // => '/repo/.build/debug/PriceTests.xctest/Contents/MacOS/PriceTests'
 */
async function findBundleExecutable(
  productsFolder: string,
  testName: string,
): Promise<string | undefined> {
  const entries = await readdir(productsFolder).catch(() => [])
  const names = entries
    .filter((entry) => entry.endsWith('.xctest'))
    .map((entry) => basename(entry, '.xctest'))
  const executableOf = (name: string): string =>
    join(productsFolder, `${name}.xctest`, 'Contents/MacOS', name)
  const moduleName = testName.slice(0, testName.indexOf('.'))
  // A target's module has `_` for every sign that no Swift name can hold.
  const own = names.find(
    (name) => name.replace(/[^\p{L}\p{M}\p{N}_]/gu, '_') === moduleName,
  )
  if (own !== undefined) return executableOf(own)
  const shared = await Promise.all(
    names
      .filter((name) => name.endsWith('PackageTests'))
      .map(executableOf)
      .map(async (path) => ({
        path,
        builtAtMs: await stat(path).then(
          ({ mtimeMs }) => mtimeMs,
          () => 0,
        ),
      })),
  )
  // A renamed package leaves its old bundle in the folder.
  return shared.toSorted((left, right) => right.builtAtMs - left.builtAtMs)[0]
    ?.path
}

/** A file the debugger will start or load, as it is now; refuses the run when there is none. */
function builtFile(
  path: string | undefined,
  what: string,
): { path: string; identity: FileIdentity } {
  const identity = path === undefined ? undefined : readFileIdentity(path)
  if (path !== undefined && identity) return { path, identity }
  throw swiftBuildError(
    'bundle-missing',
    `SwiftPM built the package, and Codebook found no ${what}; the test did not run.`,
  )
}

/**
 * Builds a package's tests as `swift test` does, checks that the declared one is among them, and says how it is started under the debugger.
 *
 * Why it exists: `swift test` builds, lists and runs in one go and cannot start its runner under a debugger; the build, the list and the runner are SwiftPM's own, so the test runs as it does for the learner. The build uses the package's own `.build` folder, so what the learner built before is not built again.
 * Called by {@link OwnedSwiftTestRun} after the learner confirmed.
 *
 * @param input - The checked declaration, the tools, SwiftPM's environment, and who hears the build.
 * @param deps - Stand-ins for tests.
 * @returns The runner with its arguments, and the bundle that holds the code.
 * @throws `SWIFT_TEST_BUILD_FAILED` with the reason.
 * @example (await buildSwiftPackageTest(input)).executable // => '/Applications/Xcode.app/Contents/Developer/usr/bin/xctest'
 */
export async function buildSwiftPackageTest(
  input: BuildSwiftPackageInput,
  deps: BuildSwiftPackageDependencies = {},
): Promise<BuiltSwiftPackageTest> {
  const { plan, tools } = input
  const swiftPm = swiftPmOf(input, deps)
  const { end, output } = await swiftPm(['build', '--build-tests'], {
    timeoutMs: SWIFT_PACKAGE_BUILD_TIMEOUT_MS,
    silenceMs: SWIFT_PACKAGE_BUILD_SILENCE_TIMEOUT_MS,
  })
  const interruption = interruptionOf(
    end,
    'swift build --build-tests',
    output,
    SWIFT_PACKAGE_BUILD_TIMEOUT_MS,
  )
  if (interruption) throw interruption
  if (end.exit?.code !== 0) throw await buildFailureOf(input, output, swiftPm)
  await assertSwiftSourcesUnchanged(plan.stops)
  const names = await answerOf(
    swiftPm,
    ['test', 'list', '--skip-build'],
    plan.workspace,
  )
  assertTestListed(names, plan.testName)
  const [productsFolder = ''] = (
    await answerOf(swiftPm, ['build', '--show-bin-path'], plan.workspace)
  ).slice(-1)
  const testBundle = builtFile(
    await findBundleExecutable(productsFolder, plan.testName),
    `test bundle for "${plan.testName}" among its products`,
  )
  const { executable, args, environment } = swiftPackageRunner({
    testName: plan.testName,
    developerDirectory: tools.developerDirectory,
    toolchain: tools.toolchain,
    bundleExecutable: testBundle.path,
    productsFolder,
  })
  const runner = builtFile(
    executable,
    `\`${basename(executable)}\` in the selected developer tools`,
  )
  return {
    executable,
    executableIdentity: runner.identity,
    args,
    environment,
    testBundle,
  }
}
