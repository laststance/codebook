import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { rustBinConfigSchema } from '../rustBinConfigSchemas'
import {
  rustTestConfigSchema,
  type RustTestConfiguration,
} from '../rustTestConfigSchemas'
import type { BuildSpawner } from '../utils/buildProcessTypes'
import { cargoTestSelectionArgs } from '../utils/cargoTestSelectionArgs'
import {
  planRustTestExecution,
  type RustTestExecutionPlan,
} from '../utils/planRustTestExecution'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { removeTestFolder } from './utils/removeTestFolder'
import { createRustSpawner } from './utils/rustCommandSpawner'
import {
  createRustWorkspace,
  rustConfiguration,
} from './utils/rustWorkspaceFixture'
import {
  addVendoredWorkspace,
  type PackageChange,
  type VendoredRepository,
} from './utils/vendoredCargoWorkspace'

/** Creates the repository with the vendored workspace; `changes` receives the workspace, whose paths a dependency names. */
async function vendoredRepository(
  context: Parameters<typeof createRustWorkspace>[0],
  changes: (
    file: (path: string) => string,
  ) => Record<string, PackageChange> = () => ({}),
): Promise<VendoredRepository> {
  const workspace = await createRustWorkspace(context)
  return addVendoredWorkspace(workspace, changes(workspace.file))
}

/**
 * Plans a declaration with the fake Cargo; returns the plan or the refusal, and what Cargo was asked.
 * @param wrap - Puts another spawner before the fake one.
 */
async function planIn(
  repository: VendoredRepository,
  overrides: Partial<RustTestConfiguration>,
  wrap: (fake: BuildSpawner) => BuildSpawner = (fake) => fake,
) {
  const { workspace } = repository
  const cargo = createRustSpawner(workspace, { metadata: repository.metadata })
  let plan: RustTestExecutionPlan | undefined
  let failure: unknown
  try {
    plan = await planRustTestExecution(
      workspace.root,
      'cargo',
      rustConfiguration(workspace, overrides),
      new AbortController().signal,
      { spawner: wrap(cargo.spawner), clock: createLibraryClock(), env: {} },
    )
  } catch (error) {
    failure = error
  }
  return { plan, failure, cargo }
}

/** The refusal's reason, sentence and details. */
function refusalOf(failure: unknown) {
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  return { message: failure.message, details: failure.details ?? {} }
}

/** A stop on line 2 of a vendored file. */
function vendoredStop(repository: VendoredRepository, path: string) {
  return { path, hash: repository.hash(path), line: 2, column: 5 }
}

/** A declaration whose test file and stop are one vendored file. */
function vendoredTest(
  repository: VendoredRepository,
  path: string,
): Partial<RustTestConfiguration> {
  return {
    testFile: path,
    testHash: repository.hash(path),
    testName: 'tests::answers',
    source: vendoredStop(repository, path),
  }
}

const LOCK = 'vendor/engine/crates/lock/src/lib.rs'
const UTIL = 'vendor/engine/crates/util/src/lib.rs'
const OTHER = 'crates/types/other/src/lib.rs'

// protects=two thirds of a repository like nubjs/nub stand in a vendored workspace the root Cargo.toml excludes; fails_when=Cargo is asked in the repository root, whose workspace does not hold the test
test('a test of a vendored workspace is planned with Cargo working in the declared cargoFolder', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)
  const engine = repository.workspace.file('vendor/engine')

  // Act
  const { plan, failure, cargo } = await planIn(repository, {
    ...vendoredTest(repository, LOCK),
    cargoFolder: 'vendor/engine',
  })

  // Assert
  assert.ok(plan, String(failure))
  assert.equal(plan.cargoRoot, engine)
  assert.equal(plan.workspace, repository.workspace.root)
  assert.equal(plan.packageName, 'engine-lock')
  assert.equal(plan.targetDirectory, join(engine, 'target'))
  assert.deepEqual(plan.stopDependencies, [])
  assert.deepEqual(
    cargo.requests.map(({ cwd }) => cwd),
    [engine],
  )
})

// protects=a chat that did not see the vendored workspace learns the one field that helps; fails_when=the refusal says only that the file belongs to no member
test('a test file of another Cargo workspace is refused with the cargoFolder to declare', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)

  // Act
  const { failure } = await planIn(repository, {
    ...vendoredTest(repository, LOCK),
    package: 'engine-lock',
  })

  // Assert
  const { message, details } = refusalOf(failure)
  assert.equal(
    message,
    'Test file "vendor/engine/crates/lock/src/lib.rs" does not belong to any Cargo workspace member. It belongs to the Cargo workspace in "vendor/engine": declare cargoFolder "vendor/engine" for a run of that workspace.',
  )
  assert.deepEqual(details, {
    reason: 'outside-package',
    sideEffects: 'none',
    path: LOCK,
    cargoFolder: 'vendor/engine',
  })
})

// protects=a run that declares a folder too many is told to leave it out; fails_when=a file of the root workspace gets no advice
test('a test file of the root workspace is refused in another cargoFolder with the advice to leave it out', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)

  // Act
  const { failure } = await planIn(repository, { cargoFolder: 'vendor/engine' })

  // Assert
  const { message, details } = refusalOf(failure)
  assert.match(
    message,
    /It belongs to the Cargo workspace at the repository root: leave cargoFolder out for a run of that workspace\.$/,
  )
  assert.equal(details.cargoFolder, '.')
})

// protects=no Cargo command runs in a folder that is none of the repository's; fails_when=a link out of the repository is followed, or a folder without a manifest reaches Cargo, which then climbs to another one
test('a cargoFolder that holds no Cargo.toml or leads out of the repository is refused before Cargo runs', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)
  const outside = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-rust-outside-')),
  )
  context.after(() => removeTestFolder(outside))
  await writeFile(join(outside, 'Cargo.toml'), '[workspace]\n')
  await symlink(outside, repository.workspace.file('linked'))
  await mkdir(repository.workspace.file('empty'))

  for (const cargoFolder of ['linked', 'empty', 'missing']) {
    // Act
    const { failure, cargo } = await planIn(repository, { cargoFolder })

    // Assert
    const { message, details } = refusalOf(failure)
    assert.equal(
      message,
      `cargoFolder "${cargoFolder}" is not a folder of the opened repository that holds a Cargo.toml. Declare the folder of the Cargo workspace or package, relative to the repository root. Nothing was built or run.`,
    )
    assert.equal(details.reason, 'cargo-folder-invalid')
    assert.deepEqual(cargo.requests, [])
  }
})

// protects=a package can hold an independent one, and a test named alike in both would run in the wrong one; fails_when=the enclosing package takes a file whose nearest Cargo.toml is another's
test('a test file of an independent crate inside a package is refused with its own folder to declare', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)

  // Act
  const { failure } = await planIn(repository, vendoredTest(repository, OTHER))

  // Assert
  const { message, details } = refusalOf(failure)
  assert.equal(
    message,
    'Test file "crates/types/other/src/lib.rs" does not belong to any Cargo workspace member. It belongs to the Cargo workspace in "crates/types/other": declare cargoFolder "crates/types/other" for a run of that workspace.',
  )
  assert.equal(details.reason, 'outside-package')
  assert.equal(details.cargoFolder, 'crates/types/other')
})

// protects=a test of the root workspace can pause in the vendored code it calls, with its variables readable; fails_when=the vendored package is refused, gets no debug information, or stays optimized by `[profile.dev.package."*"]`
test('a stop in a package of another workspace has that package compiled for the debugger', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)

  // Act
  const { plan, failure } = await planIn(repository, {
    source: vendoredStop(repository, UTIL),
  })

  // Assert
  assert.ok(plan, String(failure))
  assert.equal(plan.packageName, 'fallow-types')
  assert.deepEqual(plan.debugInfoPackages, ['fallow-types', 'engine-util'])
  assert.deepEqual(cargoTestSelectionArgs(plan, 'linux').slice(-6), [
    '--config',
    'profile.test.package.engine-util.debug=true',
    '--config',
    'profile.test.package.engine-util.strip="none"',
    '--config',
    'profile.test.package.engine-util.opt-level=0',
  ])
})

// protects=a stop belongs to the package of the nearest Cargo.toml, as the test file does, and finding it out runs no code of the project (`cargo tree` starts a configured compiler wrapper); fails_when=the enclosing package takes the stop, or Cargo is asked for more than `metadata --no-deps`
test('a stop in an independent crate inside the tested package is planned as that crate, from its manifest alone', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)

  // Act
  const { plan, failure, cargo } = await planIn(repository, {
    source: vendoredStop(repository, OTHER),
  })

  // Assert
  assert.ok(plan, String(failure))
  assert.deepEqual(
    plan.stopDependencies.map(({ name, root, stops }) => ({
      name,
      root,
      stops: stops.map(({ index }) => index),
    })),
    [
      {
        name: 'other',
        root: repository.workspace.file('crates/types/other'),
        stops: [0],
      },
    ],
  )
  assert.deepEqual(
    cargo.requests.map((request) => request.arguments),
    [['metadata', '--no-deps', '--format-version', '1']],
  )
})

// protects=a member can take a file of an independent crate in its folder into its own code (`#[path]`), and the stop there then needs the member's debug information; fails_when=only the crate the file belongs to is compiled for the debugger
test('a stop in an independent crate has the member around it compiled for the debugger too', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)
  const { workspace } = repository

  // Act
  const { plan, failure } = await planIn(repository, {
    testFile: 'crates/cli/tests/api.rs',
    testHash: workspace.hash('crates/cli/tests/api.rs'),
    testName: 'api_works',
    source: vendoredStop(repository, OTHER),
  })

  // Assert
  assert.ok(plan, String(failure))
  assert.deepEqual(plan.debugInfoPackages, [
    'fallow-cli',
    'other',
    'fallow-types',
  ])
})

// protects=a stop whose package has no name, or whose manifest lies outside the repository, never reaches a build; fails_when=the folder above it answers, or the link is followed
test('a stop whose nearest manifest names no package of the repository is refused', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)
  const { workspace } = repository
  const outside = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-rust-outside-')),
  )
  context.after(() => removeTestFolder(outside))
  await writeFile(join(outside, 'Cargo.toml'), '[package]\nname = "stranger"\n')
  const content = 'fn main() {\n    println!("a");\n}\n'
  await writeFile(workspace.file('vendor/engine/tool.rs'), content)
  await mkdir(workspace.file('vendor/linked'), { recursive: true })
  await writeFile(workspace.file('vendor/linked/tool.rs'), content)
  await symlink(
    join(outside, 'Cargo.toml'),
    workspace.file('vendor/linked/Cargo.toml'),
  )
  const stopIn = (path: string) => ({
    source: { path, hash: sha256(content), line: 2, column: 5 },
  })

  // Act
  const inVirtual = await planIn(repository, stopIn('vendor/engine/tool.rs'))
  const inLinked = await planIn(repository, stopIn('vendor/linked/tool.rs'))

  // Assert
  assert.equal(
    refusalOf(inVirtual.failure).message,
    'Stop 0 source "vendor/engine/tool.rs" does not belong to any Cargo package of the opened repository: the nearest manifest, "vendor/engine/Cargo.toml", names no package that Codebook can read.',
  )
  assert.equal(refusalOf(inLinked.failure).details.reason, 'outside-package')
})

// protects=a package Cargo builds under the old table name is accepted, and a manifest that is no file never holds the start; fails_when=only `[package]` is read, or a named pipe is opened and waited for
test('the nearest manifest is read as Cargo reads it, and only when it is a file', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)
  const { workspace } = repository
  const content = 'pub fn old() -> u8 {\n    7\n}\n'
  for (const folder of ['vendor/old', 'vendor/pipe']) {
    await mkdir(workspace.file(folder), { recursive: true })
    await writeFile(workspace.file(`${folder}/lib.rs`), content)
  }
  await writeFile(
    workspace.file('vendor/old/Cargo.toml'),
    '[project]\nname = "old-table"\n',
  )
  assert.equal(
    spawnSync('mkfifo', [workspace.file('vendor/pipe/Cargo.toml')]).status,
    0,
  )
  const stopIn = (path: string) => ({
    source: { path, hash: sha256(content), line: 2, column: 5 },
  })

  // Act
  const old = await planIn(repository, stopIn('vendor/old/lib.rs'))
  const pipe = await planIn(repository, stopIn('vendor/pipe/lib.rs'))

  // Assert
  assert.deepEqual(
    old.plan?.stopDependencies.map(({ name }) => name),
    ['old-table'],
  )
  assert.equal(refusalOf(pipe.failure).details.reason, 'outside-package')
})

// protects=a package whose Cargo.toml is a link stands in its own folder, as for Cargo; fails_when=the folder of the link's target is taken for the package, so its tests belong to nobody
test('a package whose Cargo.toml is a link inside the repository keeps its folder', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)
  const { workspace } = repository
  await mkdir(workspace.file('manifests'), { recursive: true })
  await rename(
    workspace.file('crates/types/Cargo.toml'),
    workspace.file('manifests/types.toml'),
  )
  await symlink(
    '../../manifests/types.toml',
    workspace.file('crates/types/Cargo.toml'),
  )

  // Act
  const { plan, failure } = await planIn(repository, { features: ['runtime'] })

  // Assert
  assert.ok(plan, String(failure))
  assert.equal(plan.packageRoot, workspace.file('crates/types'))
  // Cargo takes no manifest of another name.
  assert.equal(plan.manifestPath, workspace.file('crates/types/Cargo.toml'))
})

// protects=a member behind a linked folder is built in the workspace the run was planned in; fails_when=Cargo gets the folder's own path beside the features, finds no member there, and builds the folder as a workspace of its own with its own Cargo.lock and target folder
test('a member whose folder is a link is built by the path Cargo knows it by', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)
  const { workspace } = repository
  await rename(workspace.file('crates/types'), workspace.file('vendor/types'))
  await symlink('../vendor/types', workspace.file('crates/types'))

  // Act
  const { plan, failure } = await planIn(repository, { features: ['runtime'] })

  // Assert
  assert.ok(plan, String(failure))
  assert.equal(plan.packageRoot, workspace.file('vendor/types'))
  assert.deepEqual(cargoTestSelectionArgs(plan, 'linux').slice(3, 5), [
    '--manifest-path',
    workspace.file('crates/types/Cargo.toml'),
  ])
})

/** Lets the question about another workspace exit cleanly and leave a child behind that no signal ends. */
function leavingChildBehind(fake: BuildSpawner): BuildSpawner {
  return (request) => {
    const started = fake(request)
    return request.arguments.includes('--manifest-path')
      ? {
          ...started,
          treeGone: new Promise<void>(() => undefined),
          isTreeGone: () => false,
          signalTree: () => {
            throw new Error('no permission')
          },
        }
      : started
  }
}

// protects=a process that may still run is named, not hidden behind another refusal; fails_when=the answer is used without the end of its processes
test('an auxiliary Cargo command that leaves a process behind ends the start', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)

  // Act
  const { failure } = await planIn(
    repository,
    vendoredTest(repository, OTHER),
    leavingChildBehind,
  )

  // Assert
  const { message, details } = refusalOf(failure)
  assert.equal(
    message,
    '`cargo metadata` ended, but a process it started may still run, so nothing was built or run. End it, then start the run again.',
  )
  assert.equal(details.reason, 'metadata-failed')
  assert.equal(details.cleanupConfirmed, false)
})

// protects=Cargo ignores `--features` for a package chosen with --package in a workspace with resolver 1 and a root package (measured with Cargo 1.100), so a run would silently test without them; fails_when=the package's own manifest is not named beside them
test("declared features reach Cargo beside the package's own manifest", async (context) => {
  // Arrange
  const repository = await vendoredRepository(context)

  // Act
  const some = await planIn(repository, {
    features: ['runtime', 'dep-less'],
    noDefaultFeatures: true,
  })
  const all = await planIn(repository, { allFeatures: true })

  // Assert
  assert.ok(some.plan, String(some.failure))
  assert.deepEqual(cargoTestSelectionArgs(some.plan, 'linux').slice(0, 8), [
    '--package',
    'fallow-types',
    '--lib',
    '--manifest-path',
    repository.workspace.file('crates/types/Cargo.toml'),
    '--no-default-features',
    '--features',
    'runtime,dep-less',
  ])
  assert.ok(all.plan, String(all.failure))
  assert.equal(
    cargoTestSelectionArgs(all.plan, 'linux').includes('--all-features'),
    true,
  )
})

// protects=Cargo alone knows which features are on (defaults, features that enable others, `engine?/fast`, a dev-dependency that leads back), so no target it would build is refused; fails_when=a planner judges required-features itself
test('a target with required features is left to Cargo', async (context) => {
  // Arrange
  const repository = await vendoredRepository(context, (file) => ({
    'fallow-types': {
      targets: [
        {
          name: 'fallow_types',
          kind: ['lib'],
          src_path: file('crates/types/src/lib.rs'),
          'required-features': ['engine'],
        },
      ],
    },
  }))

  // Act
  const { plan, failure } = await planIn(repository, {
    features: ['engine/fast'],
  })

  // Assert
  assert.ok(plan, String(failure))
})

// protects=a chat that names the repository root as the Cargo folder gets the run of one that names none, its check for a root Cargo.toml included; fails_when="." is taken for a declared folder
test('cargoFolder "." says the same as leaving it out', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const configuration = rustTestConfigSchema.parse({
    ...rustConfiguration(workspace),
    cargoFolder: '.',
  })

  // Assert
  assert.equal(configuration.cargoFolder, undefined)
  assert.equal(
    rustTestConfigSchema.parse({
      ...rustConfiguration(workspace),
      cargoFolder: 'vendor/engine',
    }).cargoFolder,
    'vendor/engine',
  )
})

// protects=no declared word becomes a second Cargo argument or feature, and nothing contradictory is guessed; fails_when=a comma, a blank, a leading dash or allFeatures beside a list is accepted
test('a declaration whose feature is no single name, or that contradicts itself, is refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const issuesOf = (options: object) =>
    rustTestConfigSchema
      .safeParse({ ...rustConfiguration(workspace), ...options })
      .error?.issues.map(({ path }) => path.join('.')) ?? []

  // Act / Assert
  assert.deepEqual(issuesOf({ features: ['viz', 'serde/derive'] }), [])
  assert.deepEqual(issuesOf({ features: ['a,b'] }), ['features.0'])
  assert.deepEqual(issuesOf({ features: ['a b'] }), ['features.0'])
  assert.deepEqual(issuesOf({ features: ['--all-features'] }), ['features.0'])
  assert.deepEqual(issuesOf({ features: ['dep:serde'] }), ['features.0'])
  assert.deepEqual(issuesOf({ features: [] }), ['features'])
  assert.deepEqual(issuesOf({ allFeatures: true, features: ['viz'] }), [
    'allFeatures',
  ])
  assert.deepEqual(issuesOf({ allFeatures: true, noDefaultFeatures: true }), [
    'allFeatures',
  ])
  assert.deepEqual(issuesOf({ cargoFolder: '../elsewhere' }), ['cargoFolder'])
  assert.equal(
    'cargoFolder' in rustBinConfigSchema.shape &&
      'allFeatures' in rustBinConfigSchema.shape,
    true,
  )
})
