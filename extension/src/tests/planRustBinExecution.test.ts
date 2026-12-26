import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_TEST_METADATA_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'
import type {
  BuildProcess,
  BuildProcessExit,
  BuildSpawner,
  BuildSpawnRequest,
} from '../utils/buildProcessTypes'
import { planRustBinExecution } from '../utils/planRustBinExecution'
import {
  assertRustBinCwdUnchanged,
  rustBinCwdChangedError,
  verifyRustBinCwd,
} from '../utils/verifyRustBinCwd'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { removeTestFolder } from './utils/removeTestFolder'

type BinFixture = {
  root: string
  cargoHome: string
  file: (rel: string) => string
  hash: (rel: string) => string
  metadataJson: () => string
}

async function createBinFixture(context: {
  after(cb: () => Promise<void>): void
}): Promise<BinFixture> {
  const outer = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-rust-bin-plan-')),
  )
  context.after(() => removeTestFolder(outer))
  const root = join(outer, 'repo')
  const cargoHome = join(outer, 'cargo-home')
  await mkdir(cargoHome, { recursive: true })
  const files: Record<string, string> = {
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
    'crates/cli/Cargo.toml': '[package]\nname = "fallow-cli"\n',
    'crates/cli/src/main.rs':
      'fn main() {\n    let x = 1;\n    println!("{x}");\n}\n',
    'crates/cli/src/list.rs': 'pub fn run_list() -> u8 {\n    42\n}\n',
    'crates/cli/src/bin/schema.rs': 'fn main() {}\n',
    'crates/cli/src/bin/default_feat.rs': 'fn main() {}\n',
    'crates/lsp/Cargo.toml': '[package]\nname = "fallow-lsp"\n',
    'crates/lsp/src/main.rs': 'fn main() {}\n',
    'crates/core/Cargo.toml': '[package]\nname = "fallow-core"\n',
    'crates/core/src/lib.rs': 'pub fn walk() -> u8 {\n    7\n}\n',
    'scripts/outside.rs': 'pub fn outside() {}\n',
  }
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true })
    await writeFile(join(root, rel), content)
  }
  const targetDirectory = join(root, 'target')
  await mkdir(targetDirectory, { recursive: true })
  const packages = [
    {
      id: 'path+file:///ws/crates/cli#fallow-cli@0.1.0',
      name: 'fallow-cli',
      manifest_path: join(root, 'crates/cli/Cargo.toml'),
      features: {
        default: ['bundle'],
        bundle: ['trans-feat'],
        'trans-feat': [],
        'schema-emit': [],
      },
      targets: [
        {
          name: 'fallow',
          kind: ['bin'],
          src_path: join(root, 'crates/cli/src/main.rs'),
          'required-features': [],
        },
        {
          name: 'fallow-schema-emit',
          kind: ['bin'],
          src_path: join(root, 'crates/cli/src/bin/schema.rs'),
          'required-features': ['schema-emit'],
        },
        {
          name: 'fallow-default-feat',
          kind: ['bin'],
          src_path: join(root, 'crates/cli/src/bin/default_feat.rs'),
          'required-features': ['trans-feat'],
        },
      ],
    },
    {
      id: 'path+file:///ws/crates/lsp#fallow-lsp@0.1.0',
      name: 'fallow-lsp',
      manifest_path: join(root, 'crates/lsp/Cargo.toml'),
      features: {},
      targets: [
        {
          name: 'fallow-lsp',
          kind: ['bin'],
          src_path: join(root, 'crates/lsp/src/main.rs'),
          'required-features': [],
        },
      ],
    },
    {
      id: 'path+file:///ws/crates/core#fallow-core@0.1.0',
      name: 'fallow-core',
      manifest_path: join(root, 'crates/core/Cargo.toml'),
      features: {},
      targets: [
        {
          name: 'fallow_core',
          kind: ['lib'],
          src_path: join(root, 'crates/core/src/lib.rs'),
        },
      ],
    },
  ]
  return {
    root,
    cargoHome,
    file: (rel) => join(root, rel),
    hash: (rel) => sha256(files[rel] ?? ''),
    metadataJson: () =>
      JSON.stringify({
        packages,
        workspace_members: packages.map((p) => p.id),
        target_directory: targetDirectory,
        workspace_root: root,
      }),
  }
}

function createPlannerSpawner(
  metadataJson: string,
  hostTriple = 'aarch64-apple-darwin',
): { spawner: BuildSpawner; requests: BuildSpawnRequest[] } {
  const requests: BuildSpawnRequest[] = []
  const spawner: BuildSpawner = (request) => {
    requests.push(request)
    let resolveExit!: (exit: BuildProcessExit) => void
    let resolveGone!: () => void
    const exited = new Promise<BuildProcessExit>((resolve) => {
      resolveExit = resolve
    })
    const treeGone = new Promise<void>((resolve) => {
      resolveGone = resolve
    })
    let done = false
    const finish = (code: number | null): void => {
      if (done) return
      done = true
      resolveExit({ code, signal: null })
      resolveGone()
    }
    const child: BuildProcess = {
      pid: 5150,
      exited,
      treeGone,
      signalTree: () => finish(null),
      isTreeGone: () => done,
    }
    queueMicrotask(() => {
      if (request.arguments[0] === '-vV') {
        request.onOutput(`host: ${hostTriple}\n`, 'stdout')
        finish(0)
        return
      }
      if (request.arguments[0] === 'metadata') {
        request.onOutput(`${metadataJson}\n`, 'stdout')
        finish(0)
        return
      }
      finish(1)
    })
    return child
  }
  return { spawner, requests }
}

function makeConfig(
  fixture: BinFixture,
  overrides: Partial<RustBinConfiguration> = {},
): RustBinConfiguration {
  return {
    version: 1,
    adapter: 'cargo-bin',
    book: { bookId: 'book-1', revision: 1, nodeId: 'node-1', anchorIndex: 0 },
    package: 'fallow-cli',
    bin: 'fallow',
    args: ['list', '--format', 'json'],
    cwd: '.',
    source: {
      path: 'crates/cli/src/list.rs',
      hash: fixture.hash('crates/cli/src/list.rs'),
      line: 2,
      column: 1,
    },
    inspections: [{ path: 'x', mode: 'value', required: true }],
    ...overrides,
  }
}

test('planRustBinExecution resolves explicit package/bin, collects cross-crate debuginfo packages, and defaults cwd to workspace root', async (context) => {
  // Arrange
  const fixture = await createBinFixture(context)
  const { spawner, requests } = createPlannerSpawner(fixture.metadataJson())
  const config = makeConfig(fixture, {
    cwd: 'crates/cli',
    additionalStops: [
      {
        path: 'crates/core/src/lib.rs',
        hash: fixture.hash('crates/core/src/lib.rs'),
        line: 2,
        column: 1,
        anchorIndex: 1,
        inspections: [],
      },
    ],
  })

  // Act
  const plan = await planRustBinExecution(
    fixture.root,
    { cargo: 'cargo', rustc: 'rustc' },
    config,
    new AbortController().signal,
    {
      spawner,
      clock: createLibraryClock(),
      env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
      homeDirectory: dirname(fixture.root),
    },
  )

  // Assert
  assert.equal(plan.hostTriple, 'aarch64-apple-darwin')
  assert.equal(plan.packageName, 'fallow-cli')
  assert.equal(plan.bin.name, 'fallow')
  assert.equal(plan.bin.srcRealPath, fixture.file('crates/cli/src/main.rs'))
  assert.equal(plan.cwd.declaredPath, 'crates/cli')
  assert.equal(plan.cwd.realPath, fixture.file('crates/cli'))
  assert.deepEqual(plan.debugInfoPackages, ['fallow-cli', 'fallow-core'])
  assert.deepEqual(plan.args, ['list', '--format', 'json'])
  assert.equal(
    requests.every((r) => r.cwd === fixture.root),
    true,
  )
})

// protects=nothing of the project is executed before the learner agrees, whatever package a stop stands in, and everything the dialog was read from is sealed; fails_when=`cargo tree` or another command that starts a configured compiler wrapper runs for the plan, or the workspace's own manifest is left out
test('a binary with a stop outside the workspace is planned from manifests alone, and its Cargo folder is sealed as declared', async (context) => {
  // Arrange
  const fixture = await createBinFixture(context)
  await mkdir(fixture.file('vendor/lock/src'), { recursive: true })
  await writeFile(
    fixture.file('vendor/lock/Cargo.toml'),
    '[package]\nname = "vendored-lock"\n',
  )
  const content = 'pub fn lock() -> u8 {\n    7\n}\n'
  await writeFile(fixture.file('vendor/lock/src/lib.rs'), content)
  const { spawner, requests } = createPlannerSpawner(fixture.metadataJson())

  // Act
  const plan = await planRustBinExecution(
    fixture.root,
    { cargo: 'cargo', rustc: 'rustc' },
    makeConfig(fixture, {
      bin: 'fallow',
      cargoFolder: 'crates/cli',
      source: {
        path: 'vendor/lock/src/lib.rs',
        hash: sha256(content),
        line: 2,
        column: 1,
      },
    }),
    new AbortController().signal,
    {
      spawner,
      clock: createLibraryClock(),
      env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
      homeDirectory: dirname(fixture.root),
    },
  )

  // Assert
  assert.deepEqual(
    plan.stopDependencies.map(({ name }) => name),
    ['vendored-lock'],
  )
  const metadata = ['metadata', '--no-deps', '--format-version', '1']
  assert.deepEqual(
    requests.map((request) => request.arguments),
    [
      ['-vV'],
      metadata,
      // For the folder to declare, should the program not be found.
      [...metadata, '--manifest-path', fixture.file('vendor/lock/Cargo.toml')],
    ],
  )
  assert.equal(plan.cargoFolderSeal.folder.declaredPath, 'crates/cli')
  assert.deepEqual(
    plan.cargoFolderSeal.manifests.map(({ path }) => path),
    [
      fixture.file('crates/cli/Cargo.toml'),
      fixture.file('Cargo.toml'),
      fixture.file('vendor/lock/Cargo.toml'),
    ],
  )
})

// protects=the learner is not asked to agree to a program Cargo will refuse, nothing is recorded for it, and the chat reads the whole list to declare; fails_when=the features the manifest itself decides are left to the build
test('a program whose required features are off is refused before the learner is asked, with the list to declare', async (context) => {
  // Arrange
  const fixture = await createBinFixture(context)
  const planWith = (overrides: Parameters<typeof makeConfig>[1]) =>
    planRustBinExecution(
      fixture.root,
      { cargo: 'cargo', rustc: 'rustc' },
      makeConfig(fixture, overrides),
      new AbortController().signal,
      {
        spawner: createPlannerSpawner(fixture.metadataJson()).spawner,
        clock: createLibraryClock(),
        env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
        homeDirectory: dirname(fixture.root),
      },
    )

  // Act
  const refused = await planWith({
    bin: 'fallow-schema-emit',
    features: ['bundle'],
  }).catch((error: unknown) => error)
  const declared = await planWith({
    bin: 'fallow-schema-emit',
    features: ['schema-emit'],
  })
  const byDefault = await planWith({ bin: 'fallow-default-feat' })

  // Assert
  assert.ok(refused instanceof StudyError, String(refused))
  assert.equal(refused.code, 'RUST_BIN_SOURCE_REFUSED')
  assert.equal(
    refused.message,
    'The binary "fallow-schema-emit" of package "fallow-cli" requires Cargo features that are off: schema-emit. Declare features: ["bundle","schema-emit"]. Nothing was built or run.',
  )
  assert.deepEqual(refused.details, {
    reason: 'required-features',
    sideEffects: 'none',
    package: 'fallow-cli',
    bin: 'fallow-schema-emit',
    features: ['bundle', 'schema-emit'],
  })
  assert.equal(declared.bin.name, 'fallow-schema-emit')
  assert.equal(byDefault.bin.name, 'fallow-default-feat')
})

test('planRustBinExecution refuses ambiguous bin selection with candidates and resolves unique bin without package', async (context) => {
  // Arrange
  const fixture = await createBinFixture(context)
  const { spawner } = createPlannerSpawner(fixture.metadataJson())
  const deps = {
    spawner,
    clock: createLibraryClock(),
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: dirname(fixture.root),
  }

  // Act / Assert — package with 3 bins requires explicit bin
  await assert.rejects(
    () =>
      planRustBinExecution(
        fixture.root,
        { cargo: 'cargo', rustc: 'rustc' },
        makeConfig(fixture, { bin: undefined }),
        new AbortController().signal,
        deps,
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'bin-ambiguous' &&
      Array.isArray(error.details?.candidates),
  )

  // Act — unique bin name across workspace infers package cleanly
  const inferred = await planRustBinExecution(
    fixture.root,
    { cargo: 'cargo', rustc: 'rustc' },
    makeConfig(fixture, { package: undefined, bin: 'fallow-lsp' }),
    new AbortController().signal,
    deps,
  )
  assert.equal(inferred.packageName, 'fallow-lsp')
  assert.equal(inferred.bin.name, 'fallow-lsp')
})

test('planRustBinExecution refuses stops outside any Cargo workspace member and duplicate stops on the same line', async (context) => {
  // Arrange
  const fixture = await createBinFixture(context)
  const { spawner } = createPlannerSpawner(fixture.metadataJson())
  const deps = {
    spawner,
    clock: createLibraryClock(),
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: dirname(fixture.root),
  }

  // Act / Assert — stop outside workspace members
  await assert.rejects(
    () =>
      planRustBinExecution(
        fixture.root,
        { cargo: 'cargo', rustc: 'rustc' },
        makeConfig(fixture, {
          source: {
            path: 'scripts/outside.rs',
            hash: fixture.hash('scripts/outside.rs'),
            line: 1,
            column: 1,
          },
        }),
        new AbortController().signal,
        deps,
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'outside-package',
  )

  // Act / Assert — duplicate stop on same file and line
  await assert.rejects(
    () =>
      planRustBinExecution(
        fixture.root,
        { cargo: 'cargo', rustc: 'rustc' },
        makeConfig(fixture, {
          additionalStops: [
            {
              path: 'crates/cli/src/list.rs',
              hash: fixture.hash('crates/cli/src/list.rs'),
              line: 2,
              column: 4,
              anchorIndex: 1,
              inspections: [],
            },
          ],
        }),
        new AbortController().signal,
        deps,
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'stop-file' &&
      error.details?.line === 2,
  )
})

test('verifyRustBinCwd refuses symlink escapes and non-directories, and assertRustBinCwdUnchanged tolerates mtime updates while catching dir replacement', async (context) => {
  // Arrange
  const outer = await realpath(await mkdtemp(join(tmpdir(), 'codebook-cwd-')))
  context.after(() => removeTestFolder(outer))
  const workspace = join(outer, 'workspace')
  const outside = join(outer, 'outside')
  await mkdir(join(workspace, 'sub'), { recursive: true })
  await mkdir(outside, { recursive: true })
  await writeFile(join(workspace, 'plain.txt'), 'not a dir')
  await symlink(outside, join(workspace, 'escape-link'))

  // Assert — symlink escaping workspace refused
  await assert.rejects(
    () => verifyRustBinCwd(workspace, 'escape-link'),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cwd-invalid',
  )

  // Assert — regular file refused
  await assert.rejects(
    () => verifyRustBinCwd(workspace, 'plain.txt'),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cwd-invalid',
  )

  // Act — valid subdir survives file creation inside it (mtime changes, dev/ino unchanged)
  const verified = await verifyRustBinCwd(workspace, 'sub')
  await writeFile(join(workspace, 'sub', 'build-output.txt'), 'hello')
  await assertRustBinCwdUnchanged(workspace, verified)

  // Act / Assert — replacing directory with a fresh inode triggers cwd-changed (`pre-build` none, `post-build` partial)
  const movedAside = join(outer, 'sub-old')
  await rename(join(workspace, 'sub'), movedAside)
  await mkdir(join(workspace, 'sub'))
  await assert.rejects(
    () => assertRustBinCwdUnchanged(workspace, verified, 'pre-build'),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_FAILED' &&
      error.details?.reason === 'cwd-changed' &&
      error.details?.sideEffects === 'none',
  )
  await assert.rejects(
    () => assertRustBinCwdUnchanged(workspace, verified, 'post-build'),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_FAILED' &&
      error.details?.reason === 'cwd-changed' &&
      error.details?.sideEffects === 'partial' &&
      error.message.includes('already compiled'),
  )
  const launchCwdError = rustBinCwdChangedError()
  assert.equal(launchCwdError.code, 'RUST_BIN_FAILED')
  assert.equal(launchCwdError.details?.reason, 'cwd-changed')
  assert.equal(launchCwdError.details?.sideEffects, 'partial')
  assert.equal(launchCwdError.message.includes('already compiled'), true)
  await removeTestFolder(movedAside)
})

test('planRustBinExecution previews the arguments for the dialog and refuses oversized modal args preview before probing Cargo', async (context) => {
  // Arrange
  const fixture = await createBinFixture(context)
  const metadataJson = JSON.stringify({
    packages: [
      {
        id: 'path+file:///ws/crates/cli#fallow-cli@0.1.0',
        name: 'fallow-cli',
        manifest_path: join(fixture.root, 'crates/cli/Cargo.toml'),
        features: { default: [] },
        targets: [
          {
            name: 'fallow',
            kind: ['bin'],
            src_path: join(fixture.root, 'crates/cli/src/main.rs'),
            'required-features': ['default'],
          },
        ],
      },
    ],
    workspace_members: ['path+file:///ws/crates/cli#fallow-cli@0.1.0'],
    target_directory: join(fixture.root, 'target'),
    workspace_root: fixture.root,
  })
  const { spawner } = createPlannerSpawner(metadataJson)
  const deps = {
    spawner,
    clock: createLibraryClock(),
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: dirname(fixture.root),
  }

  // Act
  const plan = await planRustBinExecution(
    fixture.root,
    { cargo: 'cargo', rustc: 'rustc' },
    makeConfig(fixture, { args: ['list', '--format', 'json'] }),
    new AbortController().signal,
    deps,
  )

  // Assert
  assert.equal(plan.bin.name, 'fallow')
  assert.equal(plan.argsPreview, ', 3 arguments ["list", "--format", "json"]')

  // Act / Assert — oversized args preview is refused before confirmation so no trailing flag can be hidden
  let spawnedForOversized = false
  await assert.rejects(
    () =>
      planRustBinExecution(
        fixture.root,
        { cargo: 'cargo', rustc: 'rustc' },
        makeConfig(fixture, {
          args: ['x'.repeat(600), 'y'.repeat(600), '--delete-all'],
        }),
        new AbortController().signal,
        {
          ...deps,
          spawner: (req) => {
            spawnedForOversized = true
            return spawner(req)
          },
        },
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'args-preview-too-long' &&
      error.details?.sideEffects === 'none',
  )
  assert.equal(spawnedForOversized, false)
})

test('planRustBinExecution reports cargo metadata cancellation, timeout with rustup output, and non-zero exit failures cleanly', async (context) => {
  // Arrange
  const fixture = await createBinFixture(context)
  const baseDeps = {
    clock: createLibraryClock(),
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: dirname(fixture.root),
  }
  const makeMetadataSpawner = (
    onMetadata: (control: {
      stderr: (line: string) => void
      exit: (code: number | null) => void
    }) => void,
  ): BuildSpawner => {
    const base = createPlannerSpawner(fixture.metadataJson())
    return (request) => {
      if (request.arguments[0] !== 'metadata') return base.spawner(request)
      let resolveExit!: (exit: BuildProcessExit) => void
      let resolveGone!: () => void
      const exited = new Promise<BuildProcessExit>((resolve) => {
        resolveExit = resolve
      })
      const treeGone = new Promise<void>((resolve) => {
        resolveGone = resolve
      })
      let done = false
      const finish = (code: number | null): void => {
        if (done) return
        done = true
        resolveExit({ code, signal: null })
        resolveGone()
      }
      queueMicrotask(() =>
        onMetadata({
          stderr: (line) => request.onOutput(line, 'stderr'),
          exit: finish,
        }),
      )
      return {
        pid: 5155,
        exited,
        treeGone,
        signalTree: (): void => finish(null),
        isTreeGone: () => done,
      }
    }
  }

  // Act / Assert — cancellation during metadata
  const cancelController = new AbortController()
  let resolveCancelMetaStarted!: () => void
  const cancelMetaStarted = new Promise<void>((resolve) => {
    resolveCancelMetaStarted = resolve
  })
  const cancelPromise = planRustBinExecution(
    fixture.root,
    { cargo: 'cargo', rustc: 'rustc' },
    makeConfig(fixture),
    cancelController.signal,
    {
      ...baseDeps,
      spawner: makeMetadataSpawner(() => {
        resolveCancelMetaStarted()
      }),
    },
  )
  await cancelMetaStarted
  cancelController.abort()
  await assert.rejects(
    () => cancelPromise,
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'cancelled' &&
      error.details?.cleanupConfirmed === true,
  )

  // Act / Assert — timeout during metadata with rustup toolchain install stderr
  const timeoutClock = createLibraryClock()
  let resolveTimeoutMetaStarted!: () => void
  const timeoutMetaStarted = new Promise<void>((resolve) => {
    resolveTimeoutMetaStarted = resolve
  })
  const timeoutPromise = planRustBinExecution(
    fixture.root,
    { cargo: 'cargo', rustc: 'rustc' },
    makeConfig(fixture),
    new AbortController().signal,
    {
      ...baseDeps,
      clock: timeoutClock,
      spawner: makeMetadataSpawner((control) => {
        control.stderr('info: syncing channel updates for 1.100.0\n')
        resolveTimeoutMetaStarted()
      }),
    },
  )
  // The refusal is awaited before the clock moves, so it never stands unhandled.
  const refusedTimeout = assert.rejects(
    () => timeoutPromise,
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'timeout' &&
      error.details?.stage === 'metadata' &&
      Array.isArray(error.details?.rustupOutput),
  )
  await timeoutMetaStarted
  await timeoutClock.advance(RUST_TEST_METADATA_TIMEOUT_MS)
  await timeoutClock.advance(RUST_BUILD_SILENCE_TIMEOUT_MS)
  await refusedTimeout

  // Act / Assert — non-zero metadata exit reports metadata-failed with stderr detail
  await assert.rejects(
    () =>
      planRustBinExecution(
        fixture.root,
        { cargo: 'cargo', rustc: 'rustc' },
        makeConfig(fixture),
        new AbortController().signal,
        {
          ...baseDeps,
          spawner: makeMetadataSpawner((control) => {
            control.stderr('error: failed to parse manifest at Cargo.toml\n')
            control.exit(101)
          }),
        },
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'metadata-failed' &&
      error.message.includes('failed to parse manifest'),
  )
})

test('planRustBinExecution accepts leading-underscore binary names (_cli) and rejects omitting bin when _cli and admin both exist', async (context) => {
  // Arrange
  const fixture = await createBinFixture(context)
  await writeFile(
    join(fixture.root, 'crates/cli/src/bin/_cli.rs'),
    'fn main() {}\n',
  )
  const metadataJson = JSON.stringify({
    packages: [
      {
        name: 'fallow-cli',
        id: 'path+file:///ws/crates/cli#fallow-cli@0.1.0',
        manifest_path: join(fixture.root, 'crates/cli/Cargo.toml'),
        features: {},
        dependencies: [],
        targets: [
          {
            name: '_cli',
            kind: ['bin'],
            src_path: join(fixture.root, 'crates/cli/src/bin/_cli.rs'),
          },
          {
            name: 'admin',
            kind: ['bin'],
            src_path: join(fixture.root, 'crates/cli/src/main.rs'),
          },
        ],
      },
    ],
    workspace_members: ['path+file:///ws/crates/cli#fallow-cli@0.1.0'],
    target_directory: join(fixture.root, 'target'),
    workspace_root: fixture.root,
  })
  const deps = {
    spawner: createPlannerSpawner(metadataJson).spawner,
    clock: createLibraryClock(),
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: dirname(fixture.root),
  }

  // Act / Assert — omitting `bin` fails ambiguous (both `_cli` and `admin` are valid candidates)
  await assert.rejects(
    () =>
      planRustBinExecution(
        fixture.root,
        { cargo: 'cargo', rustc: 'rustc' },
        makeConfig(fixture, { bin: undefined }),
        new AbortController().signal,
        deps,
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'bin-ambiguous',
  )

  // Act / Assert — explicitly selecting `bin: '_cli'` succeeds
  const plan = await planRustBinExecution(
    fixture.root,
    { cargo: 'cargo', rustc: 'rustc' },
    makeConfig(fixture, { bin: '_cli' }),
    new AbortController().signal,
    {
      ...deps,
      spawner: createPlannerSpawner(metadataJson).spawner,
    },
  )
  assert.equal(plan.bin.name, '_cli')
})
