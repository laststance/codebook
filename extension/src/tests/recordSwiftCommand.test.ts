import assert from 'node:assert/strict'
import { access, mkdtemp, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { buildSwiftEnvironment } from '../utils/buildSwiftEnvironment'
import { compileSwiftCommandRecorder } from '../utils/compileSwiftCommandRecorder'
import { readSwiftcArguments } from '../utils/readSwiftcArguments'
import { recordSwiftCommand } from '../utils/recordSwiftCommand'

import { removeTestFolder } from './utils/removeTestFolder'
import {
  noSwiftTools,
  SWIFT_COMMAND,
  swiftRepository,
} from './utils/swiftRepositoryFixture'

const skip = noSwiftTools()

/**
 * Records a command of a fresh repository with the real recorder, built by the machine's own C compiler.
 * @returns What was recorded, or the refusal, with the repository's files afterwards.
 */
async function record(context: TestContext, command: string) {
  const repository = await swiftRepository(command)
  context.after(() => repository.remove())
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-swift-test-')),
  )
  context.after(() => removeTestFolder(folder))
  const environment = buildSwiftEnvironment(process.env)
  const signal = AbortSignal.timeout(50_000)
  const compiled = await compileSwiftCommandRecorder({
    folder,
    workspace: repository.root,
    environment,
    signal,
  })
  assert.equal(compiled.status, 'compiled')
  if (compiled.status !== 'compiled') throw new Error('no recorder')
  const outcome = await recordSwiftCommand({
    command: join(repository.root, 'scripts/unit-tests'),
    workspace: repository.root,
    recorder: compiled.recorder,
    environment,
    signal,
    readCompile: (call) => readSwiftcArguments(call, repository.root),
  }).then(
    (recorded) => ({ recorded, details: undefined }),
    (error: unknown) => ({
      recorded: undefined,
      details:
        typeof error === 'object' && error !== null && 'details' in error
          ? error.details
          : error,
    }),
  )
  return {
    ...outcome,
    root: repository.root,
    toolsFolder: compiled.recorder.toolsFolder,
    files: (await readdir(repository.root, { recursive: true })).sort(),
  }
}

/** The files of the fixture repository as it was written. */
const UNTOUCHED = [
  'Sources',
  'Sources/Price.swift',
  'Tests',
  'Tests/main.swift',
  'scripts',
  'scripts/unit-tests',
]

// Protects from: a test that runs with other arguments, another folder or other variables than the project gives it, and from the rest of the command running with a program that never ran.
test(
  'the command ends where it starts its program, and its flags, arguments, folder and variables are known',
  { skip },
  async (context) => {
    // Act
    const { recorded, root, files, toolsFolder } = await record(
      context,
      SWIFT_COMMAND,
    )

    // Assert
    assert.ok(recorded)
    assert.deepEqual(recorded.compile.flags, ['-swift-version', '5'])
    assert.equal(recorded.compile.programName, 'price-tests')
    assert.deepEqual(recorded.launch.args, ['--all'])
    assert.equal(recorded.launch.cwd, root)
    assert.equal(recorded.launch.environment.PRICE_CURRENCY, 'EUR')
    assert.equal(
      recorded.launch.environment.PATH?.includes(toolsFolder),
      false,
      "the recorder's folder reached the test's PATH",
    )
    assert.deepEqual(files, UNTOUCHED)
    await assert.rejects(access(recorded.compile.output), { code: 'ENOENT' })
  },
)

// Protects from: a file written into the learner's repository.
test(
  'a command that builds into the repository is refused and the repository stays as it is',
  { skip },
  async (context) => {
    // Act
    const { details, files } = await record(
      context,
      `#!/bin/bash
cd "$(dirname "$0")/.."
swiftc Sources/Price.swift Tests/main.swift -o price-tests && ./price-tests
touch after-the-program
`,
    )

    // Assert
    assert.deepEqual(details, {
      reason: 'output-in-repository',
      sideEffects: 'partial',
      detail: 'price-tests',
    })
    assert.deepEqual(files, UNTOUCHED)
  },
)

// Protects from: a SwiftPM or Xcode build started under the learner's name that Codebook cannot follow.
test(
  'a command that calls swift test or xcodebuild is refused before that tool starts',
  { skip },
  async (context) => {
    for (const [tool, call] of [
      ['swift', 'swift test'],
      ['xcodebuild', 'xcrun xcodebuild test'],
    ] as const) {
      // Act
      const { details, files } = await record(
        context,
        `#!/bin/bash
cd "$(dirname "$0")/.."
${call}
touch after-the-tool
`,
      )

      // Assert
      assert.deepEqual(details, {
        reason: 'unsupported-tool',
        sideEffects: 'partial',
        detail: tool,
      })
      assert.deepEqual(files, UNTOUCHED)
    }
  },
)

// Protects from: a run that waits for a program the command never builds or never starts.
test(
  'a command that never calls swiftc, one that never starts its program and one that compiles twice are told apart',
  { skip },
  async (context) => {
    // Arrange
    const build =
      'swiftc Sources/Price.swift Tests/main.swift -o "$(mktemp -d)/price-tests"'
    const commandOf = (lines: string) =>
      `#!/bin/bash\ncd "$(dirname "$0")/.."\n${lines}\n`

    // Act
    const silent = await record(context, commandOf('echo nothing to do'))
    const unstarted = await record(context, commandOf(build))
    const twice = await record(context, commandOf(`${build}\n${build}`))

    // Assert
    assert.deepEqual(silent.details, {
      reason: 'swiftc-not-called',
      sideEffects: 'partial',
      cleanupConfirmed: true,
    })
    assert.deepEqual(unstarted.details, {
      reason: 'program-not-started',
      sideEffects: 'partial',
      cleanupConfirmed: true,
    })
    assert.deepEqual(twice.details, {
      reason: 'several-compiles',
      sideEffects: 'partial',
    })
  },
)

// Protects from: a script that checks the compiler's version first being taken for the build.
test(
  'a question about the compiler version goes to the real compiler',
  { skip },
  async (context) => {
    // Act
    const { recorded } = await record(
      context,
      SWIFT_COMMAND.replace(
        'folder=$(mktemp -d)',
        'swiftc --version | grep -q "Swift version" || exit 9\nfolder=$(mktemp -d)',
      ),
    )

    // Assert
    assert.deepEqual(recorded?.launch.args, ['--all'])
  },
)
