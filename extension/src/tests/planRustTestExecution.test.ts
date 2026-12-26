import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_TEST_METADATA_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestConfiguration } from '../rustTestConfigSchemas'
import {
  planRustTestExecution,
  type RustTestExecutionPlan,
} from '../utils/planRustTestExecution'

import { createLibraryClock } from './utils/libraryRouteFixture'
import {
  createRustSpawner,
  type RustCommandScripts,
} from './utils/rustCommandSpawner'
import {
  createRustWorkspace,
  rustConfiguration,
  type RustWorkspace,
} from './utils/rustWorkspaceFixture'

/** Plans the declaration against the fixture workspace with a fake Cargo; returns the plan or what it threw, and the fake Cargo. */
async function planWith(
  workspace: RustWorkspace,
  configuration: RustTestConfiguration,
  scripts: RustCommandScripts = {},
) {
  const cargo = createRustSpawner(workspace, scripts)
  let plan: RustTestExecutionPlan | undefined
  let failure: unknown
  try {
    plan = await planRustTestExecution(
      workspace.root,
      'cargo',
      configuration,
      new AbortController().signal,
      {
        spawner: cargo.spawner,
        clock: createLibraryClock(),
        env: { PATH: '/usr/bin', CODEBOOK_SENTINEL: 'never-forwarded' },
      },
    )
  } catch (error) {
    failure = error
  }
  return { plan, failure, cargo }
}

/** A declaration whose test file is `path` with its true hash, and whose stop is line 2 of that file. */
function declarationFor(
  workspace: RustWorkspace,
  path: string,
  overrides: Partial<RustTestConfiguration> = {},
): RustTestConfiguration {
  return rustConfiguration(workspace, {
    testFile: path,
    testHash: workspace.hash(path),
    source: { path, hash: workspace.hash(path), line: 2, column: 5 },
    ...overrides,
  })
}

/** An additional stop on line 2 of `path` reading `value`. */
function additionalStop(workspace: RustWorkspace, path: string) {
  return {
    path,
    hash: workspace.hash(path),
    line: 2,
    column: 5,
    anchorIndex: 1,
    inspections: [{ path: 'value', mode: 'value' as const, required: true }],
  }
}

// protects=a test in a module under src/ of a one-library package gets that package and its library inferred, and Cargo metadata runs once in the workspace with the allowlisted environment; fails_when=the owning package or the lib target is not inferred, or an editor secret reaches Cargo; no_claim=real Cargo metadata
test('a module under src/ plans the package that owns it and its library', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure, cargo } = await planWith(
    workspace,
    rustConfiguration(workspace),
  )

  // Assert
  assert.ok(plan, String(failure))
  assert.equal(plan.packageName, 'fallow-types')
  assert.equal(plan.packageId, workspace.packageIds['fallow-types'])
  assert.equal(plan.packageRoot, workspace.packageRoots['fallow-types'])
  assert.deepEqual(plan.target, {
    kind: 'lib',
    name: 'fallow_types',
    srcRealPath: workspace.file('crates/types/src/lib.rs'),
  })
  assert.deepEqual(plan.debugInfoPackages, ['fallow-types'])
  const [metadata] = cargo.requestsOf('metadata')
  assert.deepEqual(metadata?.arguments, [
    'metadata',
    '--no-deps',
    '--format-version',
    '1',
  ])
  assert.equal(metadata?.cwd, workspace.root)
  assert.deepEqual(metadata?.environment, { PATH: '/usr/bin' })
})

// protects=a test in src/lib.rs of a package with a library and a binary plans the library (its exact src_path); fails_when=src/lib.rs is judged ambiguous between lib and bin; no_claim=a lib whose src_path is not src/lib.rs
test('src/lib.rs of a package with a library and a binary plans the library', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declarationFor(workspace, 'crates/core/src/lib.rs'),
  )

  // Assert
  assert.ok(plan, String(failure))
  assert.equal(plan.packageName, 'fallow-core')
  assert.deepEqual(plan.target, {
    kind: 'lib',
    name: 'fallow_core',
    srcRealPath: workspace.file('crates/core/src/lib.rs'),
  })
})

// protects=an integration test file tests/x.rs plans its own test target of the owning package, not the same-named target of another package; fails_when=the integration target is not inferred or another package's `api` is chosen; no_claim=tests/ subfolders
test('tests/api.rs plans the integration test target of its own package', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declarationFor(workspace, 'crates/core/tests/api.rs'),
  )

  // Assert
  assert.ok(plan, String(failure))
  assert.equal(plan.packageName, 'fallow-core')
  assert.deepEqual(plan.target, {
    kind: 'test',
    name: 'api',
    srcRealPath: workspace.file('crates/core/tests/api.rs'),
  })
})

// protects=a module under src/ that both the library and a binary could compile is refused with both candidates, so the chat declares the target; fails_when=one is picked silently; no_claim=which one compiles the module (Cargo's module tree is not read)
test('a module both the library and a binary could compile is refused as ambiguous', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await planWith(
    workspace,
    declarationFor(workspace, 'crates/core/src/walk.rs'),
  )

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'target-ambiguous')
  assert.deepEqual(failure.details?.candidates, [
    { kind: 'lib', name: 'fallow_core' },
    { kind: 'bin', name: 'fallow' },
  ])
})

// protects=an explicit package that is no workspace member is refused with the members' names; fails_when=the declared package is not checked against the members; no_claim=non-member path dependencies
test('a declared package that is no workspace member is refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await planWith(
    workspace,
    rustConfiguration(workspace, { package: 'fallow-graph' }),
  )

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'package-not-found')
  assert.deepEqual(failure.details?.availablePackages, [
    'fallow-types',
    'fallow-core',
    'fallow-cli',
  ])
})

// protects=a test file outside the declared package is refused before Cargo builds that package; fails_when=the declared package's folder is not checked; no_claim=re-exported modules
test('a test file outside the declared package is refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await planWith(
    workspace,
    rustConfiguration(workspace, { package: 'fallow-core' }),
  )

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'outside-package')
})

// protects=a stop in another workspace member gets that member compiled with debug information too, so its line binds under `[profile.test] debug = false`; fails_when=debugInfoPackages keeps only the test's package; no_claim=Cargo honoring the override (E1 measured it)
test('a stop in another workspace package adds that package to the debug information packages', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure } = await planWith(
    workspace,
    rustConfiguration(workspace, {
      additionalStops: [additionalStop(workspace, 'crates/core/src/walk.rs')],
    }),
  )

  // Assert
  assert.ok(plan, String(failure))
  assert.deepEqual(plan.debugInfoPackages, ['fallow-types', 'fallow-core'])
  assert.equal(plan.stops[1]?.declaredPath, 'crates/core/src/walk.rs')
})

// protects=a stop in a file no workspace member owns is refused, since Cargo never compiles it for this test and it could never bind; fails_when=the stop's owner is not checked; no_claim=files included with include!()
test('a stop outside every workspace member is refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await planWith(
    workspace,
    rustConfiguration(workspace, {
      additionalStops: [additionalStop(workspace, 'vendor/outside.rs')],
    }),
  )

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'outside-package')
  assert.equal(failure.details?.path, 'vendor/outside.rs')
})

// protects=a source edited since the chat read it answers SOURCE_CHANGED before any Cargo command runs; fails_when=the hash check is skipped or comes after metadata; no_claim=edits made after planning (the builder rechecks)
test('a test file whose hash changed answers SOURCE_CHANGED before Cargo runs', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure, cargo } = await planWith(
    workspace,
    rustConfiguration(workspace, { testHash: 'f'.repeat(64) }),
  )

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'SOURCE_CHANGED')
  assert.equal(failure.details?.path, 'crates/types/src/levenshtein.rs')
  assert.equal(cargo.requests.length, 0)
})

// protects=a Cargo metadata that fails is refused naming Cargo's last stderr line; fails_when=the failure is reported without Cargo's words or as another code; no_claim=Cargo's own message wording
test('a failing cargo metadata is refused naming its last stderr line', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await planWith(workspace, rustConfiguration(workspace), {
    metadata: (control) => {
      control.stderr('error: failed to parse manifest at `/repo/Cargo.toml`\n')
      control.exit(101)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'metadata-failed')
  assert.match(failure.message, /failed to parse manifest/)
})

// protects=rustup's install of a pinned toolchain is not cut off after seconds, which would leave half a toolchain that every later Cargo call refuses; fails_when=the short limit of `cargo metadata` counts while rustup writes that it installs
test('a cargo metadata during which rustup installs the pinned toolchain gets the time of a build', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const clock = createLibraryClock()
  let finish: (() => void) | undefined
  const cargo = createRustSpawner(workspace, {
    metadata: (control) => {
      control.stderr(
        "info: syncing channel updates for '1.101.0-aarch64-apple-darwin'\n",
      )
      finish = (): void => {
        control.stdout(`${workspace.metadataJson()}\n`)
        control.exit(0)
      }
    },
  })
  const planning = planRustTestExecution(
    workspace.root,
    'cargo',
    rustConfiguration(workspace),
    new AbortController().signal,
    { spawner: cargo.spawner, clock, env: {} },
  )
  await waitUntil(() => finish !== undefined, 'cargo metadata started', 5_000)

  // Act
  await clock.advance(RUST_TEST_METADATA_TIMEOUT_MS)
  await clock.advance(200_000)
  finish?.()
  const plan = await planning

  // Assert
  assert.equal(plan.packageName, 'fallow-types')
  assert.deepEqual(cargo.signals, [])
})

// protects=a cargo metadata that runs out of time (rustup installing the pinned toolchain) says to run `cargo metadata` once in the terminal, reports a build timeout at the metadata stage, and keeps rustup's download lines (A3); fails_when=the timeout reads as a declaration error or loses rustup's lines; no_claim=rustup's real output
test('a cargo metadata that times out while rustup downloads says to install the toolchain first', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const clock = createLibraryClock()
  const cargo = createRustSpawner(workspace, {
    metadata: (control) =>
      control.stderr(
        "info: syncing channel updates for '1.85.0-aarch64-apple-darwin'\ninfo: downloading component 'cargo'\n",
      ),
  })
  const planning = planRustTestExecution(
    workspace.root,
    'cargo',
    rustConfiguration(workspace),
    new AbortController().signal,
    { spawner: cargo.spawner, clock, env: {} },
  ).catch((error: unknown) => error)
  await waitUntil(
    () => cargo.requestsOf('metadata').length === 1,
    'cargo metadata started',
    5_000,
  )

  // Act
  // rustup has written nothing for as long as a build may be silent.
  await clock.advance(RUST_TEST_METADATA_TIMEOUT_MS)
  await clock.advance(RUST_BUILD_SILENCE_TIMEOUT_MS)
  const failure = await planning

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
  assert.deepEqual(failure.details, {
    reason: 'timeout',
    stage: 'metadata',
    cleanupConfirmed: true,
    rustupOutput: [
      "info: syncing channel updates for '1.85.0-aarch64-apple-darwin'",
      "info: downloading component 'cargo'",
    ],
  })
  assert.match(
    failure.message,
    /run `cargo metadata` \(or `rustup show`\) once in the repository's terminal/,
  )
})

// protects=metadata output that is not JSON is refused as unreadable instead of crashing the planner; fails_when=JSON.parse errors escape untyped; no_claim=partial JSON from a truncated stream
test('cargo metadata output that is not JSON is refused as unreadable', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await planWith(workspace, rustConfiguration(workspace), {
    metadata: (control) => {
      control.stdout('warning: Cargo.lock is out of date\n')
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.message, 'cargo metadata returned unreadable JSON.')
})
