import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import {
  rustBinConfigSchema,
  type RustBinConfiguration,
} from '../rustBinConfigSchemas'
import { cargoBinSelectionArgs } from '../utils/cargoBinSelectionArgs'
import { createRustBinRunAsker } from '../utils/createRustBinRunAsker'
import {
  planRustBinExecution,
  type RustBinExecutionPlan,
} from '../utils/planRustBinExecution'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { createRustSpawner } from './utils/rustCommandSpawner'
import { createRustWorkspace } from './utils/rustWorkspaceFixture'
import {
  addVendoredWorkspace,
  type PackageChange,
  type VendoredRepository,
} from './utils/vendoredCargoWorkspace'

const EXAMPLE = 'crates/types/examples/show.rs'

/** One Cargo example as `cargo metadata` lists it. */
const example = (
  name: string,
  path: string,
  requiredFeatures: string[] = [],
) => ({
  name,
  kind: ['example'],
  crate_types: ['bin'],
  src_path: path,
  'required-features': requiredFeatures,
})

/** The repository in which `pantry-types` has the examples `show` and `gated`, and no binary; `more` changes other packages. */
async function repositoryWithExamples(
  context: Parameters<typeof createRustWorkspace>[0],
  more: (
    file: (path: string) => string,
  ) => Record<string, PackageChange> = () => ({}),
): Promise<VendoredRepository> {
  const workspace = await createRustWorkspace(context)
  const { file } = workspace
  return addVendoredWorkspace(workspace, {
    'pantry-types': {
      targets: [
        example('show', file(EXAMPLE)),
        example('gated', file(EXAMPLE), ['serialize']),
        {
          name: 'embedded',
          kind: ['example'],
          crate_types: ['staticlib'],
          src_path: file(EXAMPLE),
        },
      ],
    },
    ...more(file),
  })
}

/** Plans a run whose stop is line 2 of the example; returns the plan or the refusal. */
async function planIn(
  repository: VendoredRepository,
  overrides: Partial<RustBinConfiguration>,
) {
  const { workspace } = repository
  const cargo = createRustSpawner(workspace, {
    metadata: repository.metadata,
    other: (control) => {
      control.stdout('host: aarch64-apple-darwin\n')
      control.exit(0)
    },
  })
  let plan: RustBinExecutionPlan | undefined
  let failure: unknown
  try {
    plan = await planRustBinExecution(
      workspace.root,
      { cargo: 'cargo', rustc: 'rustc' },
      {
        version: 1,
        adapter: 'cargo-bin',
        book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
        args: [],
        cwd: '.',
        source: {
          path: EXAMPLE,
          hash: repository.hash(EXAMPLE),
          line: 2,
          column: 5,
        },
        inspections: [{ path: 'x', mode: 'value', required: true }],
        ...overrides,
      },
      new AbortController().signal,
      {
        spawner: cargo.spawner,
        clock: createLibraryClock(),
        env: {},
        homeDirectory: workspace.root,
      },
    )
  } catch (error) {
    failure = error
  }
  return { plan, failure, cargo }
}

/** The refusal's sentence and details. */
function refusalOf(failure: unknown) {
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.code, 'RUST_BIN_SOURCE_REFUSED')
  return { message: failure.message, details: failure.details ?? {} }
}

// protects=`cargo run --example`, the way a library crate shows its use; fails_when=an example is no target of a run, or it is built as a binary
test('a declared example is planned and selected by its own Cargo flag', async (context) => {
  // Arrange
  const repository = await repositoryWithExamples(context)

  // Act
  const { plan, failure } = await planIn(repository, { example: 'show' })

  // Assert
  assert.ok(plan, String(failure))
  assert.deepEqual(plan.bin, {
    kind: 'example',
    name: 'show',
    srcRealPath: repository.workspace.file(EXAMPLE),
  })
  assert.deepEqual(cargoBinSelectionArgs(plan, 'linux').slice(0, 4), [
    '--package',
    'pantry-types',
    '--example',
    'show',
  ])
})

// protects=nothing is guessed: a package without a binary names its examples and runs none; fails_when=the only example is taken, or the refusal does not say how to declare one
test('a run that names no example is refused with the examples it could name', async (context) => {
  // Arrange
  const repository = await repositoryWithExamples(context)

  // Act
  const { failure } = await planIn(repository, { package: 'pantry-types' })

  // Assert
  const { message, details } = refusalOf(failure)
  assert.equal(
    message,
    'Package "pantry-types" declares no binary targets. Declare `example` to run one of its examples.',
  )
  assert.deepEqual(details.candidates, [
    { package: 'pantry-types', example: 'show' },
    {
      package: 'pantry-types',
      example: 'gated',
      requiredFeatures: ['serialize'],
    },
  ])
})

// protects=two examples of one name are never confused; fails_when=the first package's is run
test('an example two packages have is refused until package is declared', async (context) => {
  // Arrange
  const repository = await repositoryWithExamples(context, (file) => ({
    'pantry-cli': { targets: [example('show', file(EXAMPLE))] },
  }))

  // Act
  const ambiguous = await planIn(repository, { example: 'show' })
  const declared = await planIn(repository, {
    package: 'pantry-types',
    example: 'show',
  })

  // Assert
  const { message, details } = refusalOf(ambiguous.failure)
  assert.equal(
    message,
    'Multiple workspace packages declare an example target named "show"; declare `package` explicitly.',
  )
  assert.equal(details.reason, 'bin-ambiguous')
  assert.deepEqual(details.candidates, [
    { package: 'pantry-types', example: 'show' },
    { package: 'pantry-cli', example: 'show' },
  ])
  assert.equal(declared.plan?.packageName, 'pantry-types')
})

// protects=an unknown example is answered with the ones there are, and one built as a library, which cannot run, is none; fails_when=a `crate-type` example is offered
test('an example the workspace does not have is refused with those it has', async (context) => {
  // Arrange
  const repository = await repositoryWithExamples(context)

  // Act
  const { failure } = await planIn(repository, { example: 'embedded' })

  // Assert
  const { message, details } = refusalOf(failure)
  assert.equal(
    message,
    'No workspace package declares an example target named "embedded".',
  )
  assert.deepEqual(
    (details.candidates as Array<{ example: string }>).map(
      ({ example: name }) => name,
    ),
    ['show', 'gated'],
  )
})

// protects=an example behind a feature builds with the feature the declaration names; fails_when=the flags of an example leave the features out
test('an example with required features is built with the declared ones', async (context) => {
  // Arrange
  const repository = await repositoryWithExamples(context)

  // Act
  const { plan, failure } = await planIn(repository, {
    example: 'gated',
    features: ['serialize'],
  })

  // Assert
  assert.ok(plan, String(failure))
  assert.deepEqual(cargoBinSelectionArgs(plan, 'linux').slice(4, 8), [
    '--manifest-path',
    repository.workspace.file('crates/types/Cargo.toml'),
    '--features',
    'serialize',
  ])
})

// protects=a binary of a vendored workspace is found through the folder the refusal names; fails_when=package-not-found gives no way out
test('a package of another Cargo workspace is refused with the cargoFolder its stop stands in', async (context) => {
  // Arrange
  const repository = await repositoryWithExamples(context)
  const lock = 'vendor/engine/crates/lock/src/lib.rs'

  // Act
  const { failure } = await planIn(repository, {
    package: 'engine-lock',
    bin: 'engine',
    source: { path: lock, hash: repository.hash(lock), line: 2, column: 5 },
  })

  // Assert
  const { message, details } = refusalOf(failure)
  assert.equal(
    message,
    'Cargo workspace has no member package named "engine-lock". The first stop stands elsewhere. It belongs to the Cargo workspace in "vendor/engine": declare cargoFolder "vendor/engine" for a run of that workspace.',
  )
  assert.equal(details.cargoFolder, 'vendor/engine')
})

// protects=a run has one program; fails_when=bin silently wins over example
test('a declaration with both bin and example is refused', () => {
  // Act
  const parsed = rustBinConfigSchema.safeParse({
    version: 1,
    adapter: 'cargo-bin',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    bin: 'pantry',
    example: 'show',
    source: { path: EXAMPLE, hash: 'a'.repeat(64), line: 2, column: 5 },
    inspections: [{ path: 'x', mode: 'value', required: true }],
  })

  // Assert
  assert.deepEqual(
    parsed.error?.issues.map(({ message }) => message),
    ['A run has one target: declare either bin or example.'],
  )
})

// protects=the learner confirms what is really built: which kind of program, in which Cargo folder and with which features; fails_when=the dialog names a binary, or leaves an option out
test('the confirmation names the example, the Cargo folder and the features', async () => {
  // Arrange
  const shown: Array<{ title: string; detail: string }> = []
  const ask = createRustBinRunAsker(
    async (title, detail) => {
      shown.push({ title, detail })
      return 'Run once'
    },
    () => undefined,
  )

  // Act
  await ask(
    {
      runId: 'abcdef123456',
      packageName: 'engine-lock',
      kind: 'example',
      binName: 'show',
      cargoFolder: 'vendor/engine',
      cargoFeatures: { features: ['a', 'b'], noDefaultFeatures: true },
      cwd: '.',
      argsPreview: '',
    },
    new AbortController().signal,
  )

  // Assert
  assert.equal(shown[0]?.title, 'Build and run Rust example show once?')
  assert.equal(
    shown[0]?.detail.startsWith(
      'Codebook will build Cargo package engine-lock (example show) in Cargo folder vendor/engine with features a, b without default features and run it once under the debugger in working folder . for run abcdef12.',
    ),
    true,
    shown[0]?.detail,
  )
})
