import assert from 'node:assert/strict'
import { mkdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { buildAndVerifyRustTestBinary } from '../utils/buildRustTestBinary'
import type { RustTestExecutionPlan } from '../utils/planRustTestExecution'

import { createLibraryClock } from './utils/libraryRouteFixture'
import {
  artifactLine,
  createRustSpawner,
  type RustProcessControl,
} from './utils/rustCommandSpawner'
import {
  createRustWorkspace,
  type RustWorkspace,
  rustPlan,
} from './utils/rustWorkspaceFixture'

const ENGINE = 'vendor/engine/crates/lock'

/** Builds a plan with the fake Cargo; returns the refusal and which commands ran. */
async function build(
  workspace: RustWorkspace,
  overrides: Partial<RustTestExecutionPlan>,
  answer: (control: RustProcessControl) => void,
) {
  const cargo = createRustSpawner(workspace, { build: answer })
  const failure = await buildAndVerifyRustTestBinary(
    { cargo: 'cargo', rustc: 'rustc' },
    rustPlan(workspace, overrides),
    new AbortController().signal,
    { spawner: cargo.spawner, clock: createLibraryClock(), env: {} },
  ).then(
    () => undefined,
    (error: unknown) => error,
  )
  return { failure, captures: cargo.requestsOf('capture').length }
}

/** A plan whose only stop stands in the vendored package `engine-lock`. */
async function planWithVendoredStop(
  workspace: RustWorkspace,
): Promise<Partial<RustTestExecutionPlan>> {
  await mkdir(workspace.file(ENGINE), { recursive: true })
  const [ownStop] = rustPlan(workspace).stops
  assert.ok(ownStop)
  return {
    stopDependencies: [
      {
        name: 'engine-lock',
        root: workspace.file(ENGINE),
        stops: [
          {
            ...ownStop,
            citedPath: `${ENGINE}/src/lib.rs`,
            realPath: workspace.file(`${ENGINE}/src/lib.rs`),
            line: 2,
          },
        ],
      },
    ],
  }
}

/** Cargo's messages of a build: `engine-lock` as the given kind of target, reached by the given folder, then the test binary. */
const buildWith =
  (
    workspace: RustWorkspace,
    engineKind: string | undefined,
    engineFolder = ENGINE,
  ) =>
  (control: RustProcessControl): void => {
    if (engineKind)
      control.stdout(
        artifactLine({
          packageId: 'path+file:///ws/vendor/engine/crates/lock#0.1.0',
          name: 'engine_lock',
          kind: engineKind,
          srcPath: workspace.file(`${ENGINE}/src/lib.rs`),
          manifestPath: join(workspace.file(engineFolder), 'Cargo.toml'),
          executable: null,
          test: false,
        }),
      )
    control.stdout(
      artifactLine({
        packageId: workspace.packageIds['fallow-types'] ?? '',
        name: 'fallow_types',
        kind: 'lib',
        srcPath: workspace.file('crates/types/src/lib.rs'),
        manifestPath: workspace.file('crates/types/Cargo.toml'),
        executable: workspace.binary,
      }),
    )
    control.exit(0)
  }

// protects=the learner is told why a stop in another package can never be reached, before the test runs; fails_when=the run goes on to the debugger, whose sentence knows no package, or an unused `[patch]`, a dependency of another system or a build script counts as compiled into the test
test('a stop in a package Cargo did not compile for the target ends the run before the test starts', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const plan = await planWithVendoredStop(workspace)

  // Act
  const absent = await build(workspace, plan, buildWith(workspace, undefined))
  const asMacro = await build(
    workspace,
    plan,
    buildWith(workspace, 'proc-macro'),
  )

  // Assert
  assert.ok(absent.failure instanceof StudyError, String(absent.failure))
  assert.equal(absent.failure.code, 'RUST_TEST_FAILED')
  assert.equal(
    absent.failure.message,
    'A declared stop was not placed: stop 0 (vendor/engine/crates/lock/src/lib.rs:2) stands in package "engine-lock", which Cargo did not compile for this target with these features on this machine. The test did not run. Declare a stop in a package the target compiles; code of another Cargo workspace runs with the folder of that workspace as cargoFolder.',
  )
  assert.equal(absent.failure.details?.reason, 'breakpoint-unbound')
  // Build scripts and macros of the project ran in the build.
  assert.equal(absent.failure.details?.sideEffects, 'partial')
  assert.deepEqual(absent.failure.details?.stops, [
    {
      index: 0,
      path: 'vendor/engine/crates/lock/src/lib.rs',
      line: 2,
      package: 'engine-lock',
    },
  ])
  assert.equal(absent.captures, 0)
  assert.ok(asMacro.failure instanceof StudyError)
  assert.equal(asMacro.failure.details?.reason, 'breakpoint-unbound')
})

// protects=a stop in the vendored code a test calls is reached; fails_when=a package Cargo compiled, or found compiled, is read as missing
test('a stop in a dependency Cargo compiled lets the run go on', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure, captures } = await build(
    workspace,
    await planWithVendoredStop(workspace),
    buildWith(workspace, 'lib'),
  )

  // Assert
  assert.equal(failure, undefined)
  assert.equal(captures, 1)
})

// protects=a stop that ran before keeps running: the tested package takes a file of an independent crate in its folder into its own code (`#[path]`), so Cargo compiles the file and never names that crate; fails_when=the crate's absence from the build refuses the stop
test('a stop in a crate inside a compiled package is left to the debugger', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const root = workspace.file('crates/types/other')
  await mkdir(root, { recursive: true })
  const [ownStop] = rustPlan(workspace).stops
  assert.ok(ownStop)
  const stop = { ...ownStop, realPath: join(root, 'src/lib.rs'), line: 2 }

  // Act
  const { failure, captures } = await build(
    workspace,
    {
      stopDependencies: [{ name: 'other', root, stops: [stop] }],
    },
    buildWith(workspace, undefined),
  )

  // Assert
  assert.equal(failure, undefined)
  assert.equal(captures, 1)
})

// protects=the learner is told why the debugger can never pause in a linked package, instead of reading that its line holds no code; fails_when=the run goes on to the debugger, which looks for the file's own path in code that holds the link's
test('a stop in a package Cargo reaches through a link ends the run with the path of the link', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const plan = await planWithVendoredStop(workspace)
  await symlink('vendor/engine/crates/lock', workspace.file('linked'))
  const [ownStop] = rustPlan(workspace).stops
  assert.ok(ownStop)
  const stop = {
    ...ownStop,
    citedPath: `${ENGINE}/src/lib.rs`,
    realPath: workspace.file(`${ENGINE}/src/lib.rs`),
    line: 2,
  }

  // Act
  const { failure, captures } = await build(
    workspace,
    { ...plan, stops: [stop] },
    buildWith(workspace, 'lib', 'linked'),
  )

  // Assert
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(
    failure.message,
    'A declared stop was not placed: stop 0 (vendor/engine/crates/lock/src/lib.rs:2) stands in a package that Cargo reaches as "linked", another path to its folder, so the debugger finds no code of this file. The test did not run. Declare a stop in a package the target compiles; code of another Cargo workspace runs with the folder of that workspace as cargoFolder.',
  )
  assert.equal(failure.details?.reason, 'breakpoint-unbound')
  assert.deepEqual(failure.details?.stops, [
    {
      index: 0,
      path: 'vendor/engine/crates/lock/src/lib.rs',
      line: 2,
      reachedAs: 'linked',
    },
  ])
  assert.equal(captures, 0)
})

// protects=a target behind a feature is answered with the exact list to declare, also in a project that colors Cargo's output; fails_when=Cargo's sentence is lost, or the features already declared are missing from the list
test("a target whose features are off is refused in Cargo's words with the list to declare", async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await build(
    workspace,
    { cargoFeatures: { features: ['viz'] } },
    (control) => {
      control.stderr(
        '\u001b[1m\u001b[91merror\u001b[0m: target `fallow_types` in package `fallow-types` requires the features: `runtime`, `engine/fast`\nConsider enabling them by passing, e.g., `--features="runtime engine/fast"`\n',
      )
      control.exit(101)
    },
  )

  // Assert
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
  assert.match(
    failure.message,
    /requires the features: `runtime`, `engine\/fast` .* Declare features: \["viz","runtime","engine\/fast"\]\.$/,
  )
  assert.deepEqual(failure.details, {
    reason: 'required-features',
    exitCode: 101,
    features: ['viz', 'runtime', 'engine/fast'],
    cleanupConfirmed: true,
  })
})
