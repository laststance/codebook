import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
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

/** Plans the declaration against the fixture workspace with a fake Cargo; returns the plan or what it threw. */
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
      { spawner: cargo.spawner, clock: createLibraryClock(), env: {} },
    )
  } catch (error) {
    failure = error
  }
  return { plan, failure }
}

/** A declaration whose test file is `path` with its true hash, whose stop is line 2 of that file, and whose `target` is as given. */
function declaredTargetFor(
  workspace: RustWorkspace,
  path: string,
  target: RustTestConfiguration['target'],
): RustTestConfiguration {
  return rustConfiguration(workspace, {
    testFile: path,
    testHash: workspace.hash(path),
    source: { path, hash: workspace.hash(path), line: 2, column: 5 },
    target,
  })
}

/** The shape of `cargo metadata` output a test extends with a target. */
type MetadataDocument = {
  packages: Array<{
    name: string
    targets: Array<{ name: string; kind: string[]; src_path: string }>
  }>
}

// protects=a declared target resolves the ambiguity the planner refuses for a module the library and a binary share, and the run builds that target; fails_when=a declared target is ignored or refused although it could compile the file; no_claim=which target's module tree really holds the module (Cargo's module tree is not read)
test('a declared bin target plans a module the library and the binary share', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declaredTargetFor(workspace, 'crates/core/src/walk.rs', {
      kind: 'bin',
      name: 'fallow',
    }),
  )

  // Assert
  assert.ok(plan, String(failure))
  assert.equal(plan.packageName, 'fallow-core')
  assert.deepEqual(plan.target, {
    kind: 'bin',
    name: 'fallow',
    srcRealPath: workspace.file('crates/core/src/main.rs'),
  })
})

// protects=when the package holds two integration targets that each define the test, a declared target whose root is not the cited test file is refused, so the other target's same-named test never runs while the chat explains the cited file; fails_when=the declared target is selected without checking that it could compile the test file; no_claim=a test file in a module below tests/ (every target of the package could compile it)
test('a declared integration target that does not compile the cited test file is refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeFile(
    workspace.file('crates/core/tests/smoke.rs'),
    '#[test]\nfn api_works() {\n    assert_eq!(3, 3);\n}\n',
  )
  const metadata = JSON.parse(workspace.metadataJson()) as MetadataDocument
  metadata.packages
    .find((entry) => entry.name === 'fallow-core')
    ?.targets.push({
      name: 'smoke',
      kind: ['test'],
      src_path: join(workspace.root, 'crates/core/tests/smoke.rs'),
    })

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declaredTargetFor(workspace, 'crates/core/tests/api.rs', {
      kind: 'test',
      name: 'smoke',
    }),
    {
      metadata: (control) => {
        control.stdout(`${JSON.stringify(metadata)}\n`)
        control.exit(0)
      },
    },
  )

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(
    failure.message,
    'No test target named "smoke" of package "fallow-core" could compile test file "crates/core/tests/api.rs"; declare target as one of details.candidates.',
  )
  assert.deepEqual(failure.details, {
    reason: 'target-not-found',
    sideEffects: 'none',
    package: 'fallow-core',
    path: 'crates/core/tests/api.rs',
    candidates: [{ kind: 'test', name: 'api' }],
  })
})

// protects=a module under src/ declared with an integration test target is refused, as the inferred path never gives a src/ module to an integration test; fails_when=a declared integration target is accepted for a library or binary module; no_claim=a module an integration test includes with #[path]
test('a module under src/ declared with an integration test target is refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declaredTargetFor(workspace, 'crates/core/src/walk.rs', {
      kind: 'test',
      name: 'api',
    }),
  )

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'target-not-found')
  assert.deepEqual(failure.details?.candidates, [
    { kind: 'lib', name: 'fallow_core' },
    { kind: 'bin', name: 'fallow' },
  ])
})

// protects=a declared target the package does not have is refused as target-not-found, listing the package's targets so the chat can declare one it has; fails_when=a missing declared target is planned or refused under another reason; no_claim=targets of other packages
test('a declared target the package does not have is refused with the package targets', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure } = await planWith(
    workspace,
    rustConfiguration(workspace, { target: { kind: 'bin' } }),
  )

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.message, 'Package "fallow-types" has no bin target.')
  assert.deepEqual(failure.details, {
    reason: 'target-not-found',
    sideEffects: 'none',
    package: 'fallow-types',
    candidates: [{ kind: 'lib', name: 'fallow_types' }],
  })
})
