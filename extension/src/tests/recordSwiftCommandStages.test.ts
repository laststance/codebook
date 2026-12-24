import assert from 'node:assert/strict'
import { access, mkdtemp, readdir, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { BuildSpawner } from '../utils/buildProcessTypes'
import { compileSwiftCommandRecorder } from '../utils/compileSwiftCommandRecorder'
import { readSwiftcArguments } from '../utils/readSwiftcArguments'
import { recordSwiftCommand } from '../utils/recordSwiftCommand'

import { removeTestFolder } from './utils/removeTestFolder'
import { standInSwiftRecorder } from './utils/standInSwiftRecorder'
import { SWIFT_COMMAND, swiftRepository } from './utils/swiftRepositoryFixture'

/** The profile is for macOS; its reading of the records is checked on Linux as well. */
const skip = process.platform === 'win32' ? 'needs a POSIX shell' : false

/** A private folder of one run. */
async function runFolder(context: TestContext): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-swift-stages-')),
  )
  context.after(() => removeTestFolder(folder))
  return folder
}

/** Records a command of a fresh repository with the stand-in recorder, and gives what was recorded or why not. */
async function record(
  context: TestContext,
  command: string,
  signal: AbortSignal = AbortSignal.timeout(50_000),
) {
  const repository = await swiftRepository(command)
  context.after(() => repository.remove())
  const folder = await runFolder(context)
  const recorder = await standInSwiftRecorder(folder, repository.root)
  const outcome = await recordSwiftCommand({
    command: join(repository.root, 'scripts/unit-tests'),
    workspace: repository.root,
    recorder,
    // The command's own temporary folders lie in the run's, which goes with the test.
    environment: {
      PATH: process.env.PATH ?? '',
      HOME: folder,
      TMPDIR: folder,
    },
    signal,
    readCompile: (call) => readSwiftcArguments(call, repository.root),
  }).then(
    (recorded) => ({ recorded, reason: undefined }),
    (error: { details?: { reason?: string } }) => ({
      recorded: undefined,
      reason: error.details?.reason,
    }),
  )
  return {
    ...outcome,
    root: repository.root,
    toolsFolder: recorder.toolsFolder,
    files: (await readdir(repository.root)).sort(),
  }
}

const commandOf = (lines: string): string =>
  `#!/bin/bash\ncd "$(dirname "$0")/.."\n${lines}\ntouch after-the-program\n`
const BUILD =
  'swiftc Sources/Price.swift Tests/main.swift -o "$(mktemp -d)/price-tests"'

// Protects from: a test started with other arguments, another folder or other variables than its project gives it, and from the rest of the command running although the program never ran.
test(
  'a recorded command ends at the start of its program, and how it builds and starts it is known',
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
    assert.deepEqual(recorded.launch.args, ['--all'])
    assert.equal(recorded.launch.cwd, root)
    assert.equal(recorded.launch.environment.PRICE_CURRENCY, 'EUR')
    assert.equal(recorded.launch.environment.PATH?.includes(toolsFolder), false)
    assert.deepEqual(files, ['Sources', 'Tests', 'scripts'])
    await assert.rejects(access(recorded.compile.output), { code: 'ENOENT' })
  },
)

// Protects from: a run that waits for a program that never comes, or a refusal that names the wrong cause.
test(
  'each way in which a command cannot be followed is refused with its own reason',
  { skip },
  async (context) => {
    // Act
    const reasons = await Promise.all(
      [
        'echo nothing to do; exit 0',
        `${BUILD}; exit 0`,
        `${BUILD}\n${BUILD}`,
        'swift test',
        'swiftc Sources/Price.swift Tests/main.swift -o price-tests',
        `DEVELOPER_DIR=/elsewhere ${BUILD}`,
      ].map(async (lines) => (await record(context, commandOf(lines))).reason),
    )
    const cancelled = await record(
      context,
      commandOf('sleep 30'),
      AbortSignal.timeout(300),
    )

    // Assert
    assert.deepEqual(reasons, [
      'swiftc-not-called',
      'program-not-started',
      'several-compiles',
      'unsupported-tool',
      'output-in-repository',
      'unsupported-tool',
    ])
    assert.equal(cancelled.reason, 'cancelled')
  },
)

/** A compiler that ends with `code` and writes the program or not; it notes its arguments. */
function compilerEnding(
  code: number,
  options: { writes: boolean; calls: string[][] },
): BuildSpawner {
  return (request) => {
    options.calls.push([request.executable, ...request.arguments])
    const output =
      request.arguments[request.arguments.indexOf('-o') + 1] ?? 'missing'
    const written = options.writes
      ? writeFile(output, 'program', { mode: 0o755 })
      : Promise.resolve()
    let isGone = false
    const exited = written.then(() => {
      isGone = true
      return { code, signal: null }
    })
    return {
      exited,
      signalTree: () => undefined,
      treeGone: exited.then(() => undefined),
      isTreeGone: () => isGone,
    }
  }
}

// Protects from: a command started without the recorder in the place of every tool that could build, and a compiler failure read as a recorder.
test(
  'the recorder stands under the name of every build tool, and a failed compile gives none',
  { skip },
  async (context) => {
    // Arrange
    const calls: string[][] = []
    const compileWith = async (spawner: BuildSpawner) =>
      compileSwiftCommandRecorder(
        {
          folder: await runFolder(context),
          workspace: '/repo/größe "x"',
          environment: { PATH: '/usr/bin' },
          signal: new AbortController().signal,
        },
        { spawner },
      )

    // Act
    const compiled = await compileWith(
      compilerEnding(0, { writes: true, calls }),
    )
    const refused = await compileWith(
      compilerEnding(1, { writes: true, calls: [] }),
    )
    const nothingWritten = await compileWith(
      compilerEnding(0, { writes: false, calls: [] }),
    )

    // Assert
    assert.ok(compiled.status === 'compiled')
    assert.deepEqual((await readdir(compiled.recorder.toolsFolder)).sort(), [
      'swift',
      'swiftc',
      'xcodebuild',
      'xcrun',
    ])
    assert.deepEqual(calls[0]?.slice(0, 2), ['/usr/bin/xcrun', 'clang'])
    assert.ok(
      calls[0]?.includes(
        '-DCODEBOOK_WORKSPACE="/repo/gr\\303\\266\\303\\237e \\042x\\042"',
      ),
      calls[0]?.join(' '),
    )
    assert.equal(refused.status, 'failed')
    assert.equal(nothingWritten.status, 'failed')
  },
)
