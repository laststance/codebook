import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'

import type {
  BuildSpawner,
  BuildSpawnRequest,
} from '../utils/buildProcessTypes'
import {
  assertSourcesCompiled,
  buildSwiftTestProgram,
} from '../utils/buildSwiftTestProgram'
import { planSwiftTestExecution } from '../utils/planSwiftTestExecution'
import type { SwiftCompilePlan } from '../utils/readSwiftcArguments'

import { removeTestFolder } from './utils/removeTestFolder'
import {
  SWIFT_PRICE_SOURCE,
  type SwiftRepository,
  swiftRepository,
} from './utils/swiftRepositoryFixture'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})
const signal = new AbortController().signal

/** A fresh repository with a cleanup. */
async function openRepository(): Promise<SwiftRepository> {
  const repository = await swiftRepository()
  cleanups.push(() => repository.remove())
  return repository
}

/** What a fake compiler does before it exits. */
type FakeCompiler = {
  exitCode?: number
  stderr?: string
  leaves?: 'program' | 'program-and-debug-information'
  beforeExit?: () => Promise<void>
}

/** A spawner whose compiler writes the files a real one writes, or fails as told; it keeps the request. */
function fakeCompiler(behavior: FakeCompiler) {
  const requests: BuildSpawnRequest[] = []
  const spawner: BuildSpawner = (request) => {
    requests.push(request)
    let isOver = false
    const finish = async () => {
      const output = request.arguments.at(-1) ?? ''
      if (behavior.leaves) {
        await writeFile(output, 'program')
        await chmod(output, 0o755)
      }
      if (behavior.leaves === 'program-and-debug-information') {
        const folder = `${output}.dSYM/Contents/Resources/DWARF`
        await mkdir(folder, { recursive: true })
        await writeFile(join(folder, 'price-tests'), 'dwarf')
      }
      await behavior.beforeExit?.()
      if (behavior.stderr) request.onOutput(behavior.stderr, 'stderr')
      isOver = true
      return { code: behavior.exitCode ?? 0, signal: null }
    }
    const exited = finish()
    return {
      exited,
      signalTree: () => undefined,
      treeGone: exited.then(() => undefined),
      isTreeGone: () => isOver,
    }
  }
  return { spawner, requests }
}

/** Builds the fixture's test program with a fake compiler. */
async function build(repository: SwiftRepository, behavior: FakeCompiler) {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-swift-test-')),
  )
  cleanups.push(() => removeTestFolder(folder))
  const plan = await planSwiftTestExecution(
    repository.root,
    repository.declaration(),
    signal,
  )
  const compiler = fakeCompiler(behavior)
  const compile: SwiftCompilePlan = {
    cwd: repository.root,
    sources: [
      join(repository.root, 'Sources/Price.swift'),
      join(repository.root, 'Tests/main.swift'),
    ],
    flags: ['-swift-version', '5'],
    programName: 'price-tests',
    output: '/tmp/x/price-tests',
  }
  const built = await buildSwiftTestProgram(
    { plan, compile, environment: { PATH: '/usr/bin' }, folder, signal },
    { spawner: compiler.spawner },
  )
  return { built, folder, request: compiler.requests[0] }
}

/** The error a refused step throws, as its message and details. */
async function refusalOf(work: Promise<unknown>) {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  assert.ok(error instanceof Error && 'details' in error && 'code' in error)
  return { code: error.code, message: error.message, details: error.details }
}

// Protects from: a module file written into the repository, an optimized or debug-less program, and a build that keeps the command's own output place.
test('the program is compiled in the private folder with debug information and without optimization', async () => {
  // Arrange
  const repository = await openRepository()

  // Act
  const { request, folder } = await build(repository, {
    leaves: 'program-and-debug-information',
  })

  // Assert
  assert.equal(request?.executable, '/usr/bin/xcrun')
  assert.equal(request?.cwd, join(folder, 'build'))
  assert.equal(request?.environment.TMPDIR, folder)
  assert.deepEqual(request?.arguments, [
    'swiftc',
    '-swift-version',
    '5',
    join(repository.root, 'Sources/Price.swift'),
    join(repository.root, 'Tests/main.swift'),
    '-g',
    '-Onone',
    '-working-directory',
    repository.root,
    '-o',
    join(folder, 'build', 'price-tests'),
  ])
})

// Protects from: a run in which no stop binds and the debugger does not say why.
test('a build without debug information is refused', async () => {
  // Arrange
  const repository = await openRepository()

  // Act
  const refusal = await refusalOf(build(repository, { leaves: 'program' }))

  // Assert
  assert.deepEqual(refusal.details, {
    reason: 'debug-info-missing',
    sideEffects: 'partial',
  })
})

// Protects from: a learner who cannot see what the compiler said, or who reads the name of a private folder.
test('a failed compile quotes the error lines without the private folder', async () => {
  // Arrange
  const repository = await openRepository()

  // Act
  const refusal = await refusalOf(
    build(repository, {
      exitCode: 1,
      stderr: `${repository.root}/Sources/Price.swift:8:12: warning: unused\n${repository.root}/Sources/Price.swift:9:5: error: cannot find 'x' in scope\n`,
    }),
  )

  // Assert
  assert.equal(refusal.code, 'SWIFT_TEST_BUILD_FAILED')
  assert.equal(
    refusal.message,
    "`swiftc` failed to compile the test program: ./Sources/Price.swift:9:5: error: cannot find 'x' in scope",
  )
})

// Protects from: a pause on a line that no longer is the cited one.
test('a source that changes during the compile refuses the run', async () => {
  // Arrange
  const repository = await openRepository()

  // Act
  const refusal = await refusalOf(
    build(repository, {
      leaves: 'program-and-debug-information',
      beforeExit: () =>
        repository.write(
          'Sources/Price.swift',
          `// new\n${SWIFT_PRICE_SOURCE}`,
        ),
    }),
  )

  // Assert
  assert.deepEqual(refusal.details, {
    reason: 'source-changed',
    sideEffects: 'partial',
    path: 'Sources/Price.swift',
  })
})

// Protects from: a stop in a file of the app that this command never compiles, which would wait for ever.
test('a stop in a file the command does not compile is refused', async () => {
  // Arrange
  const repository = await openRepository()
  const plan = await planSwiftTestExecution(
    repository.root,
    repository.declaration(),
    signal,
  )

  // Act
  const refusal = await refusalOf(
    Promise.resolve().then(() =>
      assertSourcesCompiled(plan, {
        cwd: repository.root,
        sources: [join(repository.root, 'Tests/main.swift')],
        flags: [],
        programName: 'price-tests',
        output: '/tmp/x/price-tests',
      }),
    ),
  )

  // Assert
  assert.deepEqual(refusal.details, {
    reason: 'source-not-compiled',
    sideEffects: 'partial',
    path: 'Sources/Price.swift',
  })
})

// Protects from: a run labelled with a test the declared line does not belong to.
test('a test name that does not stand at the declared line is refused before anything runs', async () => {
  // Arrange
  const repository = await openRepository()

  // Act
  const refusal = await refusalOf(
    planSwiftTestExecution(
      repository.root,
      repository.declaration({ testName: 'P9' }),
      signal,
    ),
  )

  // Assert
  assert.equal(refusal.code, 'SWIFT_TEST_SOURCE_REFUSED')
  assert.deepEqual(refusal.details, {
    reason: 'test-name',
    sideEffects: 'none',
    path: 'Tests/main.swift',
    line: 13,
  })
})

// Protects from: a dialog that asks the learner to run a file the system would not start.
test('a command that is not executable is refused before the learner is asked', async () => {
  // Arrange
  const repository = await openRepository()
  await repository.write('scripts/unit-tests', '#!/bin/bash\n', 0o644)

  // Act
  const refusal = await refusalOf(
    planSwiftTestExecution(repository.root, repository.declaration(), signal),
  )

  // Assert
  assert.deepEqual(refusal.details, {
    reason: 'command-file',
    sideEffects: 'none',
    path: 'scripts/unit-tests',
  })
})
