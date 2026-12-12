import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { sha256 } from '../runtimeSupport/utils/sha256'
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

/** Writes a repository-relative file of the fixture workspace and returns its SHA-256, which the fixture's own hashes do not know. */
async function writeWorkspaceFile(
  workspace: RustWorkspace,
  path: string,
  content: string,
): Promise<string> {
  await mkdir(dirname(workspace.file(path)), { recursive: true })
  await writeFile(workspace.file(path), content)
  return sha256(content)
}

/** A declaration whose test file is `path` with the given hash, whose stop is line 2 of that file, and whose `target` is as given. */
function declaredTargetFor(
  workspace: RustWorkspace,
  path: string,
  hash: string,
  target: RustTestConfiguration['target'],
): RustTestConfiguration {
  return rustConfiguration(workspace, {
    testFile: path,
    testHash: hash,
    testName: 'shared::shared_case_works',
    source: { path, hash, line: 2, column: 5 },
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

/** Answers `cargo metadata` with the given document. */
function metadataAnswer(metadata: MetadataDocument): RustCommandScripts {
  return {
    metadata: (control): void => {
      control.stdout(`${JSON.stringify(metadata)}\n`)
      control.exit(0)
    },
  }
}

// protects=an integration target the chat declares is planned for a module under src/ it compiles through #[path] (`cargo metadata` states no module tree, so no rule guesses which target compiles a file); fails_when=a declared integration target is refused for a src/ file because of the file's place; no_claim=that the target really holds the test (the compiled binary's test list checks the name)
test('a declared integration target plans a src/ module it includes through #[path]', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeWorkspaceFile(
    workspace,
    'crates/core/tests/api.rs',
    '#[path = "../src/shared_tests.rs"]\nmod shared;\n',
  )
  const sharedHash = await writeWorkspaceFile(
    workspace,
    'crates/core/src/shared_tests.rs',
    '#[test]\nfn shared_case_works() {\n    assert_eq!(4, 4);\n}\n',
  )

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declaredTargetFor(
      workspace,
      'crates/core/src/shared_tests.rs',
      sharedHash,
      {
        kind: 'test',
        name: 'api',
      },
    ),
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

// protects=a [[test]] target whose root file lies under src/ is planned for a module of it when the chat declares it; fails_when=a src/ module is given only to the library or a binary when a target is declared; no_claim=the inferred target of an undeclared src/ module (planRustTestExecution.test.ts)
test('a declared [[test]] target whose root lies under src/ plans a module of it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeWorkspaceFile(
    workspace,
    'crates/core/src/unit/main.rs',
    'mod helpers;\n',
  )
  const helpersHash = await writeWorkspaceFile(
    workspace,
    'crates/core/src/unit/helpers.rs',
    '#[test]\nfn shared_case_works() {\n    assert_eq!(5, 5);\n}\n',
  )
  const metadata = JSON.parse(workspace.metadataJson()) as MetadataDocument
  metadata.packages
    .find((entry) => entry.name === 'fallow-core')
    ?.targets.push({
      name: 'unit',
      kind: ['test'],
      src_path: join(workspace.root, 'crates/core/src/unit/main.rs'),
    })

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declaredTargetFor(
      workspace,
      'crates/core/src/unit/helpers.rs',
      helpersHash,
      { kind: 'test', name: 'unit' },
    ),
    metadataAnswer(metadata),
  )

  // Assert
  assert.ok(plan, String(failure))
  assert.deepEqual(plan.target, {
    kind: 'test',
    name: 'unit',
    srcRealPath: workspace.file('crates/core/src/unit/main.rs'),
  })
})

// protects=a declared target kind without a name plans the target of that kind whose root file is the cited test file, not the first of that kind, so another integration test's same-named test never runs in its place; fails_when=the first target of the kind is planned, or the declaration is refused although one target of the kind has the file as its root; no_claim=a declared name (exactly one target of a kind has it)
test('a declared test kind without a name plans the integration target whose root is the cited test file', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeWorkspaceFile(
    workspace,
    'crates/core/tests/smoke.rs',
    '#[test]\nfn api_works() {\n    assert_eq!(3, 3);\n}\n',
  )
  const metadata = JSON.parse(workspace.metadataJson()) as MetadataDocument
  metadata.packages
    .find((entry) => entry.name === 'fallow-core')
    ?.targets.unshift({
      name: 'smoke',
      kind: ['test'],
      src_path: join(workspace.root, 'crates/core/tests/smoke.rs'),
    })

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declaredTargetFor(
      workspace,
      'crates/core/tests/api.rs',
      workspace.hash('crates/core/tests/api.rs'),
      { kind: 'test' },
    ),
    metadataAnswer(metadata),
  )

  // Assert
  assert.ok(plan, String(failure))
  assert.deepEqual(plan.target, {
    kind: 'test',
    name: 'api',
    srcRealPath: workspace.file('crates/core/tests/api.rs'),
  })
})
