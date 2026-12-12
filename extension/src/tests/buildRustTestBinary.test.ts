import assert from 'node:assert/strict'
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { RUST_TEST_BUILD_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import {
  buildAndVerifyRustTestBinary,
  type BuiltRustTestBinary,
} from '../utils/buildRustTestBinary'
import type { RustTestExecutionPlan } from '../utils/planRustTestExecution'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { removeTestFolder } from './utils/removeTestFolder'
import {
  artifactLine,
  captureRecordFile,
  cargoRunnerRecord,
  createRustSpawner,
  runCaptureRunnerWithShell,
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
  CODEBOOK_SENTINEL_TOKEN: 'never-forwarded',
}

/**
 * Builds the plan with a fake Cargo and returns the build or what it threw, with the fake.
 * @param options.signal - The run's signal; a fresh one by default.
 * @param options.platform - The system whose capture route is taken; macOS by default.
 */
async function buildWith(
  workspace: RustWorkspace,
  plan: RustTestExecutionPlan,
  scripts: RustCommandScripts = {},
  options: {
    signal?: AbortSignal
    platform?: NodeJS.Platform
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
        platform: options.platform ?? 'darwin',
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

// protects=the build is `cargo test --no-run --message-format=json` for the package and its target, with one `profile.test.package.<name>.debug=true` override per package that owns a stop, run in the workspace with the allowlisted environment; fails_when=an override, the target flag or the allowlist is lost; no_claim=that Cargo applies the override (E1 measured it)
test('the build compiles the planned target with debug information for each package that owns a stop', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const plan = rustPlan(workspace, {
    debugInfoPackages: ['fallow-types', 'fallow-core'],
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
    'fallow-types',
    '--lib',
    '--config',
    'profile.test.package.fallow-types.debug=true',
    '--config',
    'profile.test.package.fallow-core.debug=true',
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
    packageId: workspace.packageIds['fallow-core'],
    packageName: 'fallow-core',
    packageRoot: workspace.packageRoots['fallow-core'],
    target: {
      kind: 'test',
      name: 'api',
      srcRealPath: workspace.file('crates/core/tests/api.rs'),
    },
    debugInfoPackages: ['fallow-core'],
  })

  // Act
  const { built, failure } = await buildWith(workspace, plan, {
    build: (control) => {
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['fallow-cli'] ?? '',
          name: 'api',
          kind: 'test',
          srcPath: workspace.file('crates/cli/tests/api.rs'),
          executable: cliBinary,
        }),
      )
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['fallow-core'] ?? '',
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
  const mainBinary = await writeBinary(workspace, 'fallow-5e5e5e')
  const corePlan = {
    packageId: workspace.packageIds['fallow-core'],
    packageName: 'fallow-core',
    packageRoot: workspace.packageRoots['fallow-core'],
    debugInfoPackages: ['fallow-core'],
  }
  const binPlan = rustPlan(workspace, {
    ...corePlan,
    target: {
      kind: 'bin',
      name: 'fallow',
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
          packageId: workspace.packageIds['fallow-core'] ?? '',
          name: 'fallow',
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
    'fallow-core',
    '--bin',
    'fallow',
    '--config',
    'profile.test.package.fallow-core.debug=true',
  ])
  assert.deepEqual(
    binBuild.cargo.requestsOf('capture')[0]?.arguments.slice(1, 5),
    ['--package', 'fallow-core', '--bin', 'fallow'],
  )
  assert.deepEqual(
    testBuild.cargo.requestsOf('build')[0]?.arguments.slice(3, 7),
    ['--package', 'fallow-core', '--test', 'api'],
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
          packageId: workspace.packageIds['fallow-types'] ?? '',
          name: 'fallow_types',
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
  const secondBinary = await writeBinary(workspace, 'fallow_types-9f8e7d')
  const typesArtifact = (executable: string) =>
    artifactLine({
      packageId: workspace.packageIds['fallow-types'] ?? '',
      name: 'fallow_types',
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
    packageId: workspace.packageIds['fallow-types'] ?? '',
    name: 'fallow_types',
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
    /^Cargo wrote more build messages for fallow-types/,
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
      control.stderr('error: could not compile `fallow-types` (lib test)\n')
      control.exit(101)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(
    failure.message,
    'Cargo failed to compile fallow-types (lib:fallow_types): error[E0425]: cannot find value `typo` in this scope | error: could not compile `fallow-types` (lib test)',
  )
  assert.deepEqual(failure.details, {
    reason: 'build-error',
    exitCode: 101,
    cleanupConfirmed: true,
  })
})

// protects=a build past its budget ends Cargo's tree and fails as timeout; fails_when=the build waits on; no_claim=the real 180 s budget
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
  await clock.advance(RUST_TEST_BUILD_TIMEOUT_MS)
  const { failure } = await building

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(failure.details, {
    reason: 'timeout',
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
  const outsideBinary = join(outsideFolder, 'fallow_types-1a2b3c')
  await writeFile(outsideBinary, '#!/bin/sh\nexit 0\n')
  await chmod(outsideBinary, 0o755)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    build: (control) => {
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['fallow-types'] ?? '',
          name: 'fallow_types',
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
        workspace.file('crates/types/src/levenshtein.rs'),
        '// edited during the build\n',
      )
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['fallow-types'] ?? '',
          name: 'fallow_types',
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
    path: 'crates/types/src/levenshtein.rs',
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
        'levenshtein::tests::closest_match_finds_typo_twice: test\nlevenshtein::tests::keeps_case: test\nlevenshtein::bench_closest: benchmark\n',
      )
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_NOT_FOUND')
  assert.deepEqual(failure.details, {
    testName: RUST_TEST_NAME,
    candidates: ['levenshtein::tests::closest_match_finds_typo_twice'],
  })
})

// protects=the test launches with the environment and folder `cargo test` gives it, read from Cargo through a real `/bin/sh` runner: Cargo's variables and the repository's [env] arrive (a value with a newline intact), the capture variable and the shell's own do not, the editor secret never does, and the test listing already runs with them (A1); fails_when=the capture script, its NUL parsing or the filtering breaks, or the list runs with another environment; no_claim=real Cargo (a fake runs the runner as Cargo does)
test(
  'the launch environment is what Cargo gives the test, read through its runner',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const workspace = await createRustWorkspace(context)
    const packageRoot = workspace.packageRoots['fallow-types'] ?? ''
    const cargoVariables = {
      CARGO_MANIFEST_DIR: packageRoot,
      CARGO_PKG_NAME: 'fallow-types',
      RUST_MIN_STACK: '16777216',
      FALLOW_NOTE: 'first line\nsecond line',
    }

    // Act
    const { built, failure, cargo } = await buildWith(
      workspace,
      rustPlan(workspace),
      {
        capture: (control) =>
          runCaptureRunnerWithShell(control, workspace, cargoVariables),
      },
    )

    // Assert
    assert.ok(built, String(failure))
    assert.deepEqual(built.launch, {
      environment: {
        PATH: '/usr/bin:/bin',
        HOME: '/Users/learner',
        CARGO_MANIFEST_DIR: packageRoot,
        CARGO_PKG_NAME: 'fallow-types',
        RUST_MIN_STACK: '16777216',
        FALLOW_NOTE: 'first line\nsecond line',
      },
      cwd: packageRoot,
    })
    const [capture] = cargo.requestsOf('capture')
    assert.deepEqual(capture?.arguments.slice(0, 7), [
      'test',
      '--package',
      'fallow-types',
      '--lib',
      '--config',
      'profile.test.package.fallow-types.debug=true',
      '--config',
    ])
    assert.match(
      capture?.arguments[7] ?? '',
      /^target\.aarch64-apple-darwin\.runner=\["\/bin\/sh","-c",".*","codebook-capture","[^"]*\/record"\]$/,
    )
    assert.deepEqual(capture?.environment, {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/learner',
    })
    assert.deepEqual(capture?.arguments.slice(8), [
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
  const otherBinary = await writeBinary(workspace, 'fallow_types-0d0d0d')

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

// protects=a capture Cargo could not run fails the run naming Cargo's last stderr line (no silent fall back to another environment), and its private folder is removed; fails_when=the failure falls back, loses Cargo's line, or leaves the folder; no_claim=Cargo's wording
test('a failed capture fails the run with Cargo last line and removes its folder', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  let captureFolder = ''

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    capture: (control) => {
      captureFolder = dirname(captureRecordFile(control.request))
      control.stderr(
        'error: test failed, to rerun pass `-p fallow-types --lib`\n',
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
    /^`cargo test` could not report the environment Cargo gives the test \(exit code 101\)\. The test did not run\. Cargo's last line: error: test failed, to rerun pass `-p fallow-types --lib`/,
  )
  assert.notEqual(captureFolder, '')
  assert.equal(await exists(captureFolder), false)
})

// protects=Cargo that exits cleanly without Codebook's runner writing a record (the workspace's own runner ran instead) refuses the workspace's runner; fails_when=no record falls back to the allowlisted environment or reads as another failure; no_claim=which runner ran
test('a capture with no record refuses the workspace own runner', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, rustPlan(workspace), {
    capture: (control) => control.exit(0),
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
  assert.equal(failure.details?.reason, 'workspace-runner')
  assert.match(
    failure.message,
    /^This workspace sets its own Cargo test runner/,
  )
})

// protects=a project string runner that Cargo cannot merge with Codebook's array runner (measured with Cargo 1.100) is refused as the workspace's own runner, with Cargo's line and no private path of the repository; fails_when=the merge failure reads as a generic capture failure or names the repository's absolute path; no_claim=Cargo's wording in other versions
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
    /Cargo's last line: failed to merge config value from `--config cli option` into `\.\/\.cargo\/config\.toml`: expected string, but found array$/,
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

// protects=a run stopped during the capture reports cancelled (not a capture failure), ends Cargo's tree and removes the private folder; fails_when=cancellation reads as a failure or the folder stays; no_claim=a stop during `rustc -vV`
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

// protects=on Windows (no /bin/sh) the build skips the capture without crashing and the test keeps the allowlisted environment in its package folder; fails_when=Windows starts the shell capture or throws; no_claim=Windows debugging itself (a later cycle)
test('on Windows the capture is skipped and the allowlisted environment is kept', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await mkdir(join(workspace.targetDirectory, 'debug'), { recursive: true })

  // Act
  const { built, failure, cargo } = await buildWith(
    workspace,
    rustPlan(workspace),
    {},
    { platform: 'win32' },
  )

  // Assert
  assert.ok(built, String(failure))
  assert.equal(cargo.requestsOf('capture').length, 0)
  assert.equal(cargo.requestsOf('host').length, 0)
  assert.deepEqual(built.launch, {
    environment: { PATH: '/usr/bin:/bin', HOME: '/Users/learner' },
    cwd: workspace.packageRoots['fallow-types'],
  })
})
