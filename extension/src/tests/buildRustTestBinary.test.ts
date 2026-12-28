import assert from 'node:assert/strict'
import * as fileSystemPromises from 'node:fs/promises'
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

import { RUST_BUILD_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type * as BuildRustTestBinaryModule from '../utils/buildRustTestBinary'
import {
  buildAndVerifyRustTestBinary,
  type BuiltRustTestBinary,
  verifyRustBinaryIdentity,
} from '../utils/buildRustTestBinary'
import type { RustTestExecutionPlan } from '../utils/planRustTestExecution'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { loadModule } from './utils/loadModule'
import { compileWithRealRustc, findRealRustc } from './utils/realRustc'
import { removeTestFolder } from './utils/removeTestFolder'
import {
  artifactLine,
  captureRecordFile,
  cargoRunnerRecord,
  createRustSpawner,
  runCaptureRunner,
  withoutNodeCoverage,
  writeCaptureRecord,
  type RustCommandScripts,
} from './utils/rustCommandSpawner'
import {
  createRustWorkspace,
  RUST_TEST_NAME,
  rustPlan,
  type RustWorkspace,
} from './utils/rustWorkspaceFixture'

/** The editor environment every build here starts from: allowlisted variables and one secret that must never reach Cargo or the test. */
const EDITOR_ENVIRONMENT = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/learner',
  CODEBOOK_SENTINEL: 'never-forwarded',
}

/**
 * Builds the plan with a fake Cargo on Linux and returns the build or what it threw, with the fake.
 * @param options.signal - The run's signal; a fresh one by default.
 */
async function buildWith(
  workspace: RustWorkspace,
  plan: RustTestExecutionPlan,
  scripts: RustCommandScripts = {},
  options: {
    signal?: AbortSignal
    clock?: ReturnType<typeof createLibraryClock>
    cargo?: ReturnType<typeof createRustSpawner>
  } = {},
) {
  const cargo = options.cargo ?? createRustSpawner(workspace, scripts)
  let built: BuiltRustTestBinary | undefined
  let failure: unknown
  try {
    built = await buildAndVerifyRustTestBinary(
      { cargo: 'cargo', rustc: 'rustc' },
      plan,
      options.signal ?? new AbortController().signal,
      {
        spawner: cargo.spawner,
        clock: options.clock ?? createLibraryClock(),
        env: EDITOR_ENVIRONMENT,
        platform: 'linux',
      },
    )
  } catch (error) {
    failure = error
  }
  return { built, failure, cargo }
}

/** Writes an executable test binary inside the fixture's target folder and returns its canonical path. */
async function writeBinary(
  workspace: RustWorkspace,
  name: string,
): Promise<string> {
  const binary = join(workspace.targetDirectory, 'debug', 'deps', name)
  await writeFile(binary, '#!/bin/sh\nexit 0\n')
  await chmod(binary, 0o755)
  return realpath(binary)
}

/** Whether a path still exists. */
async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}

// protects=the build is `cargo test --no-run --message-format=json` for the package and its target, with one `profile.test.package.<name>.debug=true`, one `strip="none"` and one `opt-level=0` override per package that owns a stop, run in the workspace with the allowlisted environment; fails_when=an override, the target flag or the allowlist is lost; no_claim=that Cargo applies the override (E1 measured it)
test('the build compiles the planned target with debug information for each package that owns a stop', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const plan = rustPlan(workspace, {
    debugInfoPackages: ['pantry-types', 'pantry-core'],
  })

  // Act
  const { built, failure, cargo } = await buildWith(workspace, plan)

  // Assert
  assert.ok(built, String(failure))
  const [build] = cargo.requestsOf('build')
  assert.deepEqual(build?.arguments, [
    'test',
    '--no-run',
    '--message-format=json',
    '--package',
    'pantry-types',
    '--lib',
    '--config',
    'profile.test.package.pantry-types.debug=true',
    '--config',
    'profile.test.package.pantry-types.strip="none"',
    '--config',
    'profile.test.package.pantry-types.opt-level=0',
    '--config',
    'profile.test.package.pantry-core.debug=true',
    '--config',
    'profile.test.package.pantry-core.strip="none"',
    '--config',
    'profile.test.package.pantry-core.opt-level=0',
    '--config',
    'term.progress.when="always"',
    '--config',
    'term.progress.width=100',
  ])
  assert.equal(build?.cwd, workspace.root)
  assert.deepEqual(build?.environment, {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/learner',
  })
  assert.equal(built.executable, await realpath(workspace.binary))
})

// protects=among artifacts of same-named targets of other packages (two `api` integration tests), the one of the planned package id and src_path is chosen; fails_when=the package id or src_path filter is dropped and another package's binary runs; no_claim=Cargo's artifact order
test('the binary of the planned package is chosen among same-named targets of other packages', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const coreBinary = await writeBinary(workspace, 'api-c0ffee')
  const cliBinary = await writeBinary(workspace, 'api-beef01')
  const plan = rustPlan(workspace, {
    packageId: workspace.packageIds['pantry-core'],
    packageName: 'pantry-core',
    packageRoot: workspace.packageRoots['pantry-core'],
    target: {
      kind: 'test',
      name: 'api',
      srcRealPath: workspace.file('crates/core/tests/api.rs'),
    },
    debugInfoPackages: ['pantry-core'],
  })

  // Act
  const { built, failure } = await buildWith(workspace, plan, {
    build: (control) => {
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['pantry-cli'] ?? '',
          name: 'api',
          kind: 'test',
          srcPath: workspace.file('crates/cli/tests/api.rs'),
          executable: cliBinary,
        }),
      )
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['pantry-core'] ?? '',
          name: 'api',
          kind: 'test',
          srcPath: workspace.file('crates/core/tests/api.rs'),
          executable: coreBinary,
        }),
      )
      control.exit(0)
    },
    capture: async (control) => {
      const record = cargoRunnerRecord(workspace, control.request)
      await writeCaptureRecord(control.request, {
        ...record,
        arguments: [coreBinary, ...record.arguments.slice(1)],
      })
      control.exit(0)
    },
  })

  // Assert
  assert.ok(built, String(failure))
  assert.equal(built.executable, coreBinary)
})

// protects=a test of a binary target builds and records with `--bin <name>`, and one of an integration test with `--test <name>`, so Cargo compiles the planned target and no other; fails_when=a target kind maps to another flag or loses its name; no_claim=the library flag (the first test of this file)
test('a binary or integration test target is selected by its own Cargo flag and name', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const mainBinary = await writeBinary(workspace, 'pantry-5e5e5e')
  const corePlan = {
    packageId: workspace.packageIds['pantry-core'],
    packageName: 'pantry-core',
    packageRoot: workspace.packageRoots['pantry-core'],
    debugInfoPackages: ['pantry-core'],
  }
  const binPlan = rustPlan(workspace, {
    ...corePlan,
    target: {
      kind: 'bin',
      name: 'pantry',
      srcRealPath: workspace.file('crates/core/src/main.rs'),
    },
  })
  const testPlan = rustPlan(workspace, {
    ...corePlan,
    target: {
      kind: 'test',
      name: 'api',
      srcRealPath: workspace.file('crates/core/tests/api.rs'),
    },
  })

  // Act
  const binBuild = await buildWith(workspace, binPlan, {
    build: (control) => {
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['pantry-core'] ?? '',
          name: 'pantry',
          kind: 'bin',
          srcPath: workspace.file('crates/core/src/main.rs'),
          executable: mainBinary,
        }),
      )
      control.exit(0)
    },
    capture: async (control) => {
      const record = cargoRunnerRecord(workspace, control.request)
      await writeCaptureRecord(control.request, {
        ...record,
        arguments: [mainBinary, ...record.arguments.slice(1)],
      })
      control.exit(0)
    },
  })
  const testBuild = await buildWith(workspace, testPlan, {
    build: (control) => control.exit(101),
  })

  // Assert
  assert.ok(binBuild.built, String(binBuild.failure))
  assert.deepEqual(binBuild.cargo.requestsOf('build')[0]?.arguments, [
    'test',
    '--no-run',
    '--message-format=json',
    '--package',
    'pantry-core',
    '--bin',
    'pantry',
    '--config',
    'profile.test.package.pantry-core.debug=true',
    '--config',
    'profile.test.package.pantry-core.strip="none"',
    '--config',
    'profile.test.package.pantry-core.opt-level=0',
    '--config',
    'term.progress.when="always"',
    '--config',
    'term.progress.width=100',
  ])
  assert.deepEqual(
    binBuild.cargo.requestsOf('capture')[0]?.arguments.slice(1, 5),
    ['--package', 'pantry-core', '--bin', 'pantry'],
  )
  assert.deepEqual(
    testBuild.cargo.requestsOf('build')[0]?.arguments.slice(3, 7),
    ['--package', 'pantry-core', '--test', 'api'],
  )
})

// protects=a build that emitted no test binary of the planned target fails as artifact-missing instead of running something else; fails_when=an empty artifact list is accepted; no_claim=why Cargo emitted none
test('a build that emits no matching test binary fails as artifact-missing', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    build: (control) => {
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['pantry-types'] ?? '',
          name: 'pantry_types',
          kind: 'lib',
          srcPath: workspace.file('crates/types/src/lib.rs'),
          executable: null,
          test: false,
        }),
      )
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
  assert.equal(failure.details?.reason, 'artifact-missing')
})

// protects=two different binaries matching the planned target fail as artifact-ambiguous instead of picking one; fails_when=the first match is taken; no_claim=how Cargo could emit two
test('a build that emits two matching test binaries fails as artifact-ambiguous', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const secondBinary = await writeBinary(workspace, 'pantry_types-9f8e7d')
  const typesArtifact = (executable: string) =>
    artifactLine({
      packageId: workspace.packageIds['pantry-types'] ?? '',
      name: 'pantry_types',
      kind: 'lib',
      srcPath: workspace.file('crates/types/src/lib.rs'),
      executable,
    })

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    build: (control) => {
      control.stdout(typesArtifact(workspace.binary))
      control.stdout(typesArtifact(secondBinary))
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'artifact-ambiguous')
})

// protects=a Cargo JSON message split across output chunks is still read as one artifact; fails_when=chunks are parsed one by one; no_claim=the OS's chunk sizes
test('an artifact message split across output chunks is still found', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const line = artifactLine({
    packageId: workspace.packageIds['pantry-types'] ?? '',
    name: 'pantry_types',
    kind: 'lib',
    srcPath: workspace.file('crates/types/src/lib.rs'),
    executable: workspace.binary,
  })

  // Act
  const { built, failure } = await buildWith(workspace, rustPlan(workspace), {
    build: (control) => {
      control.stdout(line.slice(0, 40))
      control.stdout(line.slice(40, 90))
      control.stdout(line.slice(90))
      control.exit(0)
    },
  })

  // Assert
  assert.ok(built, String(failure))
  assert.equal(built.executable, await realpath(workspace.binary))
})

// protects=a Cargo message over the per-line bound ends the build with a sentence that says so, not as a compile error of the learner's code; fails_when=the stdout-limit ending is reported as a compiler failure or the build goes on; no_claim=the 1 MiB bound's value
test('a Cargo message over the line bound ends the build and says so', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    build: (control) =>
      control.stdout(`{"reason":"${'x'.repeat(1024 * 1024)}"}\n`),
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
  assert.match(
    failure.message,
    /^Cargo wrote more build messages for pantry-types/,
  )
})

// protects=a compile error is reported with Cargo's last stderr lines and its exit code, as build-error; fails_when=the stderr tail or exit code is lost; no_claim=the masking rules
test('a compile error is reported with the compiler lines and the exit code', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    build: (control) => {
      control.stderr('error[E0425]: cannot find value `typo` in this scope\n')
      control.stderr('error: could not compile `pantry-types` (lib test)\n')
      control.exit(101)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(
    failure.message,
    'Cargo failed to compile pantry-types (lib:pantry_types): error[E0425]: cannot find value `typo` in this scope | error: could not compile `pantry-types` (lib test)',
  )
  assert.deepEqual(failure.details, {
    reason: 'build-error',
    exitCode: 101,
    cleanupConfirmed: true,
  })
})

// protects=a build past its budget ends Cargo's tree and fails as timeout; fails_when=the build waits on; no_claim=the budget's length
test('a build past its time budget fails as timeout', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const clock = createLibraryClock()
  const cargo = createRustSpawner(workspace, { build: () => undefined })
  const building = buildWith(
    workspace,
    rustPlan(workspace),
    {},
    { clock, cargo },
  )
  await waitUntil(
    () => cargo.requestsOf('build').length === 1,
    'the build started',
    5_000,
  )

  // Act
  await clock.advance(RUST_BUILD_TIMEOUT_MS)
  const { failure } = await building

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(failure.details, {
    reason: 'timeout',
    limit: 'whole-build',
    cleanupConfirmed: true,
  })
  assert.deepEqual(cargo.signals, [{ kind: 'build', signal: 'SIGTERM' }])
})

// protects=a run stopped before its build starts spawns no Cargo; fails_when=the pre-spawn cancellation check is lost; no_claim=a stop between two commands
test('a build cancelled before it starts spawns no Cargo', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const controller = new AbortController()
  controller.abort()

  // Act
  const { failure, cargo } = await buildWith(
    workspace,
    rustPlan(workspace),
    {},
    {
      signal: controller.signal,
    },
  )

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(failure.details, {
    reason: 'cancelled',
    cleanupConfirmed: true,
  })
  assert.equal(cargo.requests.length, 0)
})

// protects=a run stopped during the build ends Cargo's tree and reports cancelled with the tree confirmed; fails_when=the build tree is left running; no_claim=the real process group
test('a build cancelled while Cargo compiles ends its tree', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const controller = new AbortController()
  const cargo = createRustSpawner(workspace, { build: () => undefined })
  const building = buildWith(
    workspace,
    rustPlan(workspace),
    {},
    {
      signal: controller.signal,
      cargo,
    },
  )
  await waitUntil(
    () => cargo.requestsOf('build').length === 1,
    'the build started',
    5_000,
  )

  // Act
  controller.abort()
  const { failure } = await building

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(failure.details, {
    reason: 'cancelled',
    cleanupConfirmed: true,
  })
  assert.deepEqual(cargo.signals, [{ kind: 'build', signal: 'SIGTERM' }])
})

// protects=an executable path outside Cargo's target folder (a link or a hostile message) is refused before it is hashed or run; fails_when=the target-folder containment check is dropped; no_claim=links inside the target folder
test('an executable outside the target folder is refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const outsideFolder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-rust-outside-')),
  )
  context.after(() => removeTestFolder(outsideFolder))
  const outsideBinary = join(outsideFolder, 'pantry_types-1a2b3c')
  await writeFile(outsideBinary, '#!/bin/sh\nexit 0\n')
  await chmod(outsideBinary, 0o755)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    build: (control) => {
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['pantry-types'] ?? '',
          name: 'pantry_types',
          kind: 'lib',
          srcPath: workspace.file('crates/types/src/lib.rs'),
          executable: outsideBinary,
        }),
      )
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'binary-outside-target')
})

// protects=a source edited while Cargo compiled fails as source-changed, so the stops never point at lines of another version; fails_when=the post-build hash recheck is dropped; no_claim=edits after the check
test('a source changed while Cargo compiled fails the build', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    build: async (control) => {
      await writeFile(
        workspace.file('crates/types/src/near_misses.rs'),
        '// edited during the build\n',
      )
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['pantry-types'] ?? '',
          name: 'pantry_types',
          kind: 'lib',
          srcPath: workspace.file('crates/types/src/lib.rs'),
          executable: workspace.binary,
        }),
      )
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(failure.details, {
    reason: 'source-changed',
    path: 'crates/types/src/near_misses.rs',
  })
})

// protects=a declared test name the binary does not list fails as RUST_TEST_NOT_FOUND with the names it does list that share the last segment; fails_when=the exact-name check is skipped or candidates are lost; no_claim=libtest's listing format of other versions
test('a test the binary does not list fails as not found with close candidates', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    list: (control) => {
      control.stdout(
        'near_misses::tests::nearest_label_finds_typo_twice: test\nnear_misses::tests::keeps_case: test\nnear_misses::bench_closest: benchmark\n',
      )
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_NOT_FOUND')
  assert.deepEqual(failure.details, {
    testName: RUST_TEST_NAME,
    candidates: ['near_misses::tests::nearest_label_finds_typo_twice'],
  })
})

/** The installed compiler the tests that build Codebook's real recorder use, or `undefined` where none is installed (they skip). */
const REAL_RUSTC = findRealRustc()

// protects=the test launches with the environment and folder `cargo test` gives it, read from Cargo through Codebook's real recorder compiled by the real `rustc`: Cargo's variables and the repository's [env] arrive (a value with a newline intact, and `SHLVL` as the repository sets it, which a shell runner overwrote), the record file's path does not, the editor secret never does, and the test listing already runs with them (A1); fails_when=the recorder, its NUL parsing or the record reading breaks, or the list runs with another environment; no_claim=real Cargo (a fake starts the runner as Cargo does)
test(
  'the launch environment is what Cargo gives the test, read through its runner',
  {
    skip: REAL_RUSTC
      ? false
      : 'no rustc is installed on this machine to build the recorder',
  },
  async (context) => {
    // Arrange
    const workspace = await createRustWorkspace(context)
    const packageRoot = workspace.packageRoots['pantry-types'] ?? ''
    const cargoVariables = {
      CARGO_MANIFEST_DIR: packageRoot,
      CARGO_PKG_NAME: 'pantry-types',
      RUST_MIN_STACK: '16777216',
      PANTRY_NOTE: 'first line\nsecond line',
      SHLVL: '7',
    }

    // Act
    const { built, failure, cargo } = await buildWith(
      workspace,
      rustPlan(workspace),
      {
        recorder: compileWithRealRustc(REAL_RUSTC ?? ''),
        capture: (control) =>
          runCaptureRunner(control, workspace, cargoVariables),
      },
    )

    // Assert
    assert.ok(built, String(failure))
    assert.deepEqual(
      {
        ...built.launch,
        environment: withoutNodeCoverage(built.launch.environment),
      },
      {
        environment: {
          PATH: '/usr/bin:/bin',
          HOME: '/Users/learner',
          CARGO_MANIFEST_DIR: packageRoot,
          CARGO_PKG_NAME: 'pantry-types',
          RUST_MIN_STACK: '16777216',
          PANTRY_NOTE: 'first line\nsecond line',
          SHLVL: '7',
        },
        cwd: packageRoot,
      },
    )
    const [capture] = cargo.requestsOf('capture')
    assert.deepEqual(capture?.arguments.slice(0, 11), [
      'test',
      '--package',
      'pantry-types',
      '--lib',
      '--config',
      'profile.test.package.pantry-types.debug=true',
      '--config',
      'profile.test.package.pantry-types.strip="none"',
      '--config',
      'profile.test.package.pantry-types.opt-level=0',
      '--config',
    ])
    assert.match(
      capture?.arguments[11] ?? '',
      /^target\.'cfg\(all\(\)\)'\.runner=\["[^"]*\/codebook-rust-recorder","[^"]*\/record"\]$/,
    )
    assert.deepEqual(capture?.environment, {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/learner',
    })
    assert.deepEqual(capture?.arguments.slice(12), [
      '--',
      '--exact',
      RUST_TEST_NAME,
      '--nocapture',
      '--test-threads=1',
    ])
    const [list] = cargo.requestsOf('list')
    assert.equal(list?.cwd, packageRoot)
    assert.deepEqual(list?.environment, built.launch.environment)
  },
)

// protects=when Cargo would run another program than the binary the build selected, the run fails as artifact-ambiguous instead of debugging the wrong binary; fails_when=the canonical program comparison is dropped; no_claim=how Cargo could pick another binary
test('a capture naming another program than the built binary fails as artifact-ambiguous', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const otherBinary = await writeBinary(workspace, 'pantry_types-0d0d0d')

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    capture: async (control) => {
      const record = cargoRunnerRecord(workspace, control.request)
      await writeCaptureRecord(control.request, {
        ...record,
        arguments: [otherBinary, ...record.arguments.slice(1)],
      })
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
  assert.deepEqual(failure.details, {
    reason: 'artifact-ambiguous',
    stage: 'environment-capture',
  })
})

// protects=a capture Cargo ended with an error and no record fails the run naming Cargo's last stderr line and saying the test may have run (no record proves Codebook's runner started), with no silent fall back to another environment, and its private folder is removed; fails_when=the failure falls back, loses Cargo's line, claims the test did not run, or leaves the folder; no_claim=Cargo's wording
test('a failed capture fails the run with Cargo last line and removes its folder', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  let captureFolder = ''

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    capture: (control) => {
      captureFolder = dirname(captureRecordFile(control.request))
      control.stderr(
        'error: test failed, to rerun pass `-p pantry-types --lib`\n',
      )
      control.exit(101)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
  assert.equal(failure.details?.reason, 'environment-capture-failed')
  assert.match(
    failure.message,
    /^`cargo test` could not report the environment Cargo gives the test \(exit code 101\)\. The test may have run once, outside Codebook's debugger, through another runner\. Cargo's last line: error: test failed, to rerun pass `-p pantry-types --lib`/,
  )
  assert.doesNotMatch(failure.message, /The test did not run/)
  assert.notEqual(captureFolder, '')
  assert.equal(await exists(captureFolder), false)
})

// protects=Cargo that exits cleanly without Codebook's runner writing a record (the workspace's own runner started the test instead) refuses the workspace's runner and says the test may have run once outside the debugger, never that it did not run; fails_when=no record falls back to the allowlisted environment, reads as another failure, or claims the test did not run; no_claim=which runner ran
test('a capture with no record refuses the workspace own runner and says the test may have run', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    capture: (control) => control.exit(0),
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
  assert.deepEqual(failure.details, {
    reason: 'workspace-runner',
    stage: 'environment-capture',
  })
  assert.equal(
    failure.message,
    "This workspace sets its own Cargo test runner (`runner` under `[target]` in its Cargo configuration), which this version of Codebook does not run, and Cargo started the test through it instead of Codebook's recorder. The test may have run once, outside Codebook's debugger, through another runner.",
  )
})

/** The runner a workspace's own Cargo configuration sets, in the four cases measured with Cargo 1.100 on 2026-12-12. */
type WorkspaceRunner = 'none' | 'host-triple' | 'cfg-unix' | 'other-triple'

/**
 * A capture that answers as Cargo 1.100 answered when measured: which runner Cargo starts, given the key of Codebook's `--config` runner and the workspace's own runner.
 * With Codebook's `cfg(all())` key, a runner of the host triple takes precedence (Cargo exits 0 and the workspace's runner runs the test, no record), another `cfg` runner conflicts (exit 101, nothing runs), and no runner or one of another triple leaves Codebook's runner. With a key naming the host triple, Codebook's array replaces the workspace's runner in every case and Codebook's runner records.
 * @param workspace - The fixture workspace.
 * @param workspaceRunner - What the workspace's own configuration sets.
 * @returns The capture script.
 */
function cargoResolvingRunner(
  workspace: RustWorkspace,
  workspaceRunner: WorkspaceRunner,
): NonNullable<RustCommandScripts['capture']> {
  return async (control): Promise<void> => {
    const hasCfgKey = control.request.arguments.some((argument) =>
      argument.startsWith("target.'cfg(all())'.runner="),
    )
    const codebookRunnerWins =
      !hasCfgKey ||
      workspaceRunner === 'none' ||
      workspaceRunner === 'other-triple'
    if (codebookRunnerWins) {
      await writeCaptureRecord(
        control.request,
        cargoRunnerRecord(workspace, control.request),
      )
      control.exit(0)
      return
    }
    if (workspaceRunner === 'host-triple') {
      // The workspace's runner ran the test binary itself.
      control.stdout(
        `running 1 test\ntest ${RUST_TEST_NAME} ... ok\n\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s\n`,
      )
      control.exit(0)
      return
    }
    control.stderr(
      "error: several matching instances of `target.'cfg(..)'.runner` in configurations\n",
    )
    control.exit(101)
  }
}

/** Each workspace runner of the measured table, with what the capture must answer. */
const WORKSPACE_RUNNER_ROWS: Array<{
  workspaceRunner: WorkspaceRunner
  title: string
  expected: { built: true } | { reason: 'workspace-runner'; message: RegExp }
}> = [
  {
    workspaceRunner: 'none',
    title:
      'a workspace with no runner of its own is captured by Codebook runner',
    expected: { built: true },
  },
  {
    workspaceRunner: 'host-triple',
    title:
      'a workspace runner of the host target is refused, saying the test may have run',
    expected: {
      reason: 'workspace-runner',
      message:
        /Cargo started the test through it instead of Codebook's recorder\. The test may have run once, outside Codebook's debugger, through another runner\.$/,
    },
  },
  {
    workspaceRunner: 'cfg-unix',
    title: 'a workspace runner of a cfg target is refused, saying nothing ran',
    expected: {
      reason: 'workspace-runner',
      message:
        /which this version of Codebook does not run\. The test did not run\. Cargo's last line: error: several matching instances of `target\.'cfg\(\.\.\)'\.runner` in configurations$/,
    },
  },
  {
    workspaceRunner: 'other-triple',
    title:
      'a workspace runner of another target leaves Codebook runner in place',
    expected: { built: true },
  },
]

for (const row of WORKSPACE_RUNNER_ROWS)
  // protects=Codebook's capture runner is keyed on `target.'cfg(all())'.runner`, so a workspace's own runner is never silently replaced: per the measured row, Cargo starts Codebook's runner (the build goes on) or the run is refused as workspace-runner with a true sentence about whether the test ran; fails_when=the key names the host triple (Codebook's array then replaces the workspace's runner), or a refusal claims the wrong thing about the test running; no_claim=Cargo's precedence rules beyond the four measured rows
  test(row.title, async (context) => {
    // Arrange
    const workspace = await createRustWorkspace(context)

    // Act
    const { built, failure } = await buildWith(workspace, rustPlan(workspace), {
      capture: cargoResolvingRunner(workspace, row.workspaceRunner),
    })

    // Assert
    if ('built' in row.expected) {
      assert.ok(built, String(failure))
      assert.equal(built.launch.environment.RUST_MIN_STACK, '16777216')
      return
    }
    assert.ok(failure instanceof StudyError)
    assert.equal(failure.details?.reason, row.expected.reason)
    assert.match(failure.message, row.expected.message)
  })

// protects=a project string runner under Codebook's own key that Cargo cannot merge with Codebook's array runner (measured with Cargo 1.100) is refused as the workspace's own runner, saying the test did not run, with Cargo's line and no private path of the repository; fails_when=the merge failure reads as a generic capture failure or names the repository's absolute path; no_claim=Cargo's wording in other versions
test('a project runner Cargo cannot merge is refused as the workspace own runner', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    capture: (control) => {
      control.stderr(
        'error: could not load Cargo configuration\n\nCaused by:\n',
      )
      control.stderr(
        `  failed to merge config value from \`--config cli option\` into \`${workspace.root}/.cargo/config.toml\`: expected string, but found array\n`,
      )
      control.exit(101)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'workspace-runner')
  assert.match(
    failure.message,
    /does not run\. The test did not run\. Cargo's last line: failed to merge config value from `--config cli option` into `\.\/\.cargo\/config\.toml`: expected string, but found array$/,
  )
})

// protects=a record whose binary follows other arguments (a project runner composed with Codebook's wraps the test) is refused as the workspace's own runner; fails_when=a wrapped command is accepted because it ends with the right binary; no_claim=how Cargo composes runners in other versions
test('a record of a wrapped command refuses the workspace own runner', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    capture: async (control) => {
      const record = cargoRunnerRecord(workspace, control.request)
      await writeCaptureRecord(control.request, {
        ...record,
        arguments: ['/usr/bin/nice', '-n', '5', ...record.arguments],
      })
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'workspace-runner')
})

// protects=two runner invocations for one test (two test executables selected) fail as artifact-ambiguous instead of trusting the last record; fails_when=the record count is not checked; no_claim=how Cargo could select two
test('a capture with two records fails as artifact-ambiguous', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    capture: async (control) => {
      const record = cargoRunnerRecord(workspace, control.request)
      await writeCaptureRecord(control.request, record)
      await writeCaptureRecord(control.request, record)
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(failure.details, {
    reason: 'artifact-ambiguous',
    stage: 'environment-capture',
    records: 2,
  })
})

// protects=a run stopped during the capture reports cancelled (not a capture failure), ends Cargo's tree and removes the private folder; fails_when=cancellation reads as a failure or the folder stays; no_claim=a stop before the capture starts
test('a capture cancelled while Cargo runs ends its tree and removes its folder', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const controller = new AbortController()
  let captureFolder = ''
  const cargo = createRustSpawner(workspace, {
    capture: (control) => {
      captureFolder = dirname(captureRecordFile(control.request))
    },
  })
  const building = buildWith(
    workspace,
    rustPlan(workspace),
    {},
    {
      signal: controller.signal,
      cargo,
    },
  )
  await waitUntil(() => captureFolder !== '', 'the capture started', 5_000)

  // Act
  controller.abort()
  const { failure } = await building

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(failure.details, {
    reason: 'cancelled',
    cleanupConfirmed: true,
  })
  assert.deepEqual(cargo.signals, [{ kind: 'capture', signal: 'SIGTERM' }])
  assert.equal(await exists(captureFolder), false)
})

// protects=a successful capture leaves no private folder behind; fails_when=the folder is removed only on failure; no_claim=the folder's permissions
test('a successful capture removes its private folder', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  let captureFolder = ''

  // Act
  const { built, failure } = await buildWith(workspace, rustPlan(workspace), {
    capture: async (control) => {
      captureFolder = dirname(captureRecordFile(control.request))
      await writeCaptureRecord(
        control.request,
        cargoRunnerRecord(workspace, control.request),
      )
      control.exit(0)
    },
  })

  // Assert
  assert.ok(built, String(failure))
  assert.notEqual(captureFolder, '')
  assert.equal(await exists(captureFolder), false)
})

/**
 * Loads the builder with a file system that records every whole-file read of one path, so a test sees whether the builder holds that file whole in memory.
 * @param watchedPath - The canonical path whose whole reads are recorded.
 * @returns The loaded builder and the recorded reads.
 */
async function loadBuilderWatchingWholeReads(watchedPath: string) {
  const wholeReads: string[] = []
  const fileSystem = {
    ...fileSystemPromises,
    readFile: (...readArguments: Parameters<typeof readFile>) => {
      if (String(readArguments[0]) === watchedPath)
        wholeReads.push(String(readArguments[0]))
      return readFile(...readArguments)
    },
  }
  const builder = await loadModule<typeof BuildRustTestBinaryModule>(
    resolve(__dirname, '../utils/buildRustTestBinary.js'),
    { 'node:fs/promises': fileSystem },
  )
  return { builder, wholeReads }
}

// protects=the extension host is never blocked by reading a test binary of hundreds of megabytes whole: the build's hash and the recheck before launch read the binary through a stream, with the same digest; fails_when=either hash reads the binary whole with readFile; no_claim=the event loop's timing; seam=the file system the loaded builder reads through
test('the test binary is hashed through a stream at the build and before launch', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const binary = await realpath(workspace.binary)
  const { builder, wholeReads } = await loadBuilderWatchingWholeReads(binary)
  const cargo = createRustSpawner(workspace)

  // Act
  const built = await builder.buildAndVerifyRustTestBinary(
    { cargo: 'cargo', rustc: 'rustc' },
    rustPlan(workspace),
    new AbortController().signal,
    {
      spawner: cargo.spawner,
      clock: createLibraryClock(),
      env: EDITOR_ENVIRONMENT,
    },
  )
  await builder.verifyRustBinaryIdentity(
    built.executable,
    built.executableSha256,
  )

  // Assert
  assert.equal(built.executableSha256, sha256('#!/bin/sh\nexit 0\n'))
  assert.deepEqual(wholeReads, [])
})

// protects=a binary rewritten after the build is refused before the debugger starts it, with binary-changed; fails_when=the recheck before launch compares nothing or accepts other bytes; no_claim=a rewrite after the recheck
test('a binary rewritten after the build is refused as binary-changed before launch', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const { built, failure } = await buildWith(workspace, rustPlan(workspace))
  assert.ok(built, String(failure))
  await writeFile(built.executable, '#!/bin/sh\nexit 1\n')

  // Act
  const refusal = await verifyRustBinaryIdentity(
    built.executable,
    built.executableSha256,
  ).catch((error: unknown) => error)

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'RUST_TEST_FAILED')
  assert.deepEqual(refusal.details, { reason: 'binary-changed' })
})
