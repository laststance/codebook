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

import { RUST_BIN_BUILD_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type {
  BuildProcess,
  BuildProcessExit,
  BuildSpawner,
  BuildSpawnRequest,
} from '../utils/buildProcessTypes'
import {
  buildAndVerifyRustBinBinary,
  verifyRustBinBinaryIdentity,
} from '../utils/buildRustBinBinary'
import type { RustBinExecutionPlan } from '../utils/planRustBinExecution'
import { verifyRustBinCwd } from '../utils/verifyRustBinCwd'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { removeTestFolder } from './utils/removeTestFolder'
import {
  artifactLine,
  recorderOutputPath,
  writeCaptureRecord,
} from './utils/rustCommandSpawner'

type BinBuildHarness = {
  outer: string
  workspace: string
  cargoHome: string
  binary: string
  plan: RustBinExecutionPlan
}

async function createBinBuildHarness(context: {
  after(cb: () => Promise<void>): void
}): Promise<BinBuildHarness> {
  const outer = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-rust-bin-build-')),
  )
  context.after(() => removeTestFolder(outer))
  const workspace = join(outer, 'repo')
  const cargoHome = join(outer, 'cargo-home')
  const srcPath = join(workspace, 'crates/cli/src/main.rs')
  const targetDirectory = join(workspace, 'target')
  const binary = join(targetDirectory, 'debug', 'fallow')
  await mkdir(dirname(srcPath), { recursive: true })
  await mkdir(dirname(binary), { recursive: true })
  await mkdir(cargoHome, { recursive: true })
  const sourceText = 'fn main() {\n    println!("ok");\n}\n'
  await writeFile(srcPath, sourceText)
  await writeFile(
    join(workspace, 'crates/cli/Cargo.toml'),
    '[package]\nname = "fallow-cli"\n',
  )
  await writeFile(binary, '#!/bin/sh\nexit 0\n')
  await chmod(binary, 0o755)
  const cwd = await verifyRustBinCwd(workspace, '.')
  const plan: RustBinExecutionPlan = {
    workspace,
    hostTriple: 'aarch64-apple-darwin',
    packageId: 'path+file:///ws/crates/cli#fallow-cli@0.1.0',
    packageName: 'fallow-cli',
    packageRoot: join(workspace, 'crates/cli'),
    manifestPath: join(workspace, 'crates/cli/Cargo.toml'),
    targetDirectory,
    bin: { name: 'fallow', srcRealPath: await realpath(srcPath) },
    cwd,
    args: ['list', '--secret-token', 'do-not-pass-to-cargo-run'],
    stops: [
      {
        index: 0,
        declaredPath: 'crates/cli/src/main.rs',
        citedPath: 'crates/cli/src/main.rs',
        realPath: await realpath(srcPath),
        hash: sha256(sourceText),
        line: 2,
        column: 1,
        inspections: [],
      },
    ],
    debugInfoPackages: ['fallow-cli'],
  }
  return { outer, workspace, cargoHome, binary: await realpath(binary), plan }
}

type BinScript = (control: {
  request: BuildSpawnRequest
  stdout: (text: string) => void
  stderr: (text: string) => void
  exit: (code: number | null) => void
}) => void | Promise<void>

function createBinBuildSpawner(
  harness: BinBuildHarness,
  scripts: Partial<Record<'build' | 'recorder' | 'capture', BinScript>> = {},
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
    const control = {
      request,
      stdout: (text: string): void => request.onOutput(text, 'stdout'),
      stderr: (text: string): void => request.onOutput(text, 'stderr'),
      exit: finish,
    }
    const child: BuildProcess = {
      pid: 6262,
      exited,
      treeGone,
      signalTree: () => finish(null),
      isTreeGone: () => done,
    }
    queueMicrotask(async () => {
      const first = request.arguments[0]
      if (first === 'build') {
        if (scripts.build) {
          await scripts.build(control)
          return
        }
        control.stdout(
          artifactLine({
            packageId: harness.plan.packageId,
            name: 'fallow',
            kind: 'bin',
            srcPath: harness.plan.bin.srcRealPath,
            executable: harness.binary,
            test: false,
          }),
        )
        finish(0)
        return
      }
      if (request.arguments.includes('codebook_rust_recorder')) {
        if (scripts.recorder) {
          await scripts.recorder(control)
          return
        }
        const out = recorderOutputPath(request)
        await writeFile(out, '#!/bin/sh\nexit 0\n')
        await chmod(out, 0o755)
        finish(0)
        return
      }
      if (first === 'run') {
        if (scripts.capture) {
          await scripts.capture(control)
          return
        }
        // Emulate real `cargo run` from workspace root passing relative `argv[0] = "target/debug/fallow"`!
        await writeCaptureRecord(request, {
          folder: harness.workspace,
          arguments: ['target/debug/fallow'],
          environment: {
            PATH: '/usr/bin',
            CARGO_MANIFEST_DIR: harness.plan.packageRoot,
            CARGO_PKG_NAME: 'fallow-cli',
            DYLD_FALLBACK_LIBRARY_PATH: '/opt/rust/lib',
          },
        })
        finish(0)
        return
      }
      finish(1)
    })
    return child
  }
  return { spawner, requests }
}

test('buildAndVerifyRustBinBinary runs build and capture in workspace root, keeps user args out of cargo run, and accepts relative argv[0]', async (context) => {
  // Arrange
  const harness = await createBinBuildHarness(context)
  const { spawner, requests } = createBinBuildSpawner(harness)
  let folderCallbackCount = 0

  // Act
  const built = await buildAndVerifyRustBinBinary(
    { cargo: 'cargo', rustc: 'rustc' },
    harness.plan,
    new AbortController().signal,
    {
      spawner,
      clock: createLibraryClock(),
      env: {
        PATH: '/usr/bin',
        CARGO_HOME: harness.cargoHome,
        OPENAI_API_KEY: 'val',
      },
      platform: 'darwin',
      homeDirectory: harness.outer,
      onCaptureFolderCreated: () => {
        folderCallbackCount += 1
      },
    },
  )

  // Assert
  assert.equal(built.executable, harness.binary)
  assert.equal(built.captured.cleanupIssue, undefined)
  assert.equal(folderCallbackCount, 1)
  assert.equal(
    built.captured.environment.CARGO_MANIFEST_DIR,
    harness.plan.packageRoot,
  )
  assert.equal(
    built.captured.environment.DYLD_FALLBACK_LIBRARY_PATH,
    '/opt/rust/lib',
  )
  const buildReq = requests.find((r) => r.arguments[0] === 'build')
  const captureReq = requests.find((r) => r.arguments[0] === 'run')
  assert.equal(buildReq?.cwd, harness.workspace)
  assert.equal(captureReq?.cwd, harness.workspace)
  assert.equal(buildReq?.environment.OPENAI_API_KEY, undefined)
  assert.equal(
    captureReq?.arguments.some((arg) =>
      arg.startsWith('target.aarch64-apple-darwin.runner='),
    ),
    true,
  )
  // User CLI args (which may hold secrets) MUST NEVER be forwarded to `cargo run` capture!
  assert.equal(
    captureReq?.arguments.includes('do-not-pass-to-cargo-run'),
    false,
  )
  assert.equal(captureReq?.arguments.at(-1), '--')
})

test('buildAndVerifyRustBinBinary refuses cross-target binary output outside host debug dir', async (context) => {
  // Arrange
  const harness = await createBinBuildHarness(context)
  const foreignBinary = join(
    harness.plan.targetDirectory,
    'wasm32-unknown-unknown',
    'debug',
    'fallow',
  )
  await mkdir(dirname(foreignBinary), { recursive: true })
  await writeFile(foreignBinary, '#!/bin/sh\nexit 0\n')
  await chmod(foreignBinary, 0o755)
  const { spawner } = createBinBuildSpawner(harness, {
    build: (control) => {
      control.stdout(
        artifactLine({
          packageId: harness.plan.packageId,
          name: 'fallow',
          kind: 'bin',
          srcPath: harness.plan.bin.srcRealPath,
          executable: foreignBinary,
          test: false,
        }),
      )
      control.exit(0)
    },
  })

  // Act / Assert
  await assert.rejects(
    () =>
      buildAndVerifyRustBinBinary(
        { cargo: 'cargo', rustc: 'rustc' },
        harness.plan,
        new AbortController().signal,
        {
          spawner,
          clock: createLibraryClock(),
          env: { PATH: '/usr/bin', CARGO_HOME: harness.cargoHome },
          platform: 'darwin',
          homeDirectory: harness.outer,
        },
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cross-target',
  )
})

test('buildAndVerifyRustBinBinary enforces the 300 s cold multi-crate build timeout budget', async (context) => {
  // Arrange
  const harness = await createBinBuildHarness(context)
  const clock = createLibraryClock()
  let resolveBuildStarted!: () => void
  const buildStarted = new Promise<void>((resolve) => {
    resolveBuildStarted = resolve
  })
  const { spawner } = createBinBuildSpawner(harness, {
    build: () => {
      // Never exits until signalled by timeout.
      resolveBuildStarted()
    },
  })

  // Act
  const pending = buildAndVerifyRustBinBinary(
    { cargo: 'cargo', rustc: 'rustc' },
    harness.plan,
    new AbortController().signal,
    {
      spawner,
      clock,
      env: { PATH: '/usr/bin', CARGO_HOME: harness.cargoHome },
      platform: 'linux',
      homeDirectory: harness.outer,
    },
  )
  await buildStarted
  clock.advance(RUST_BIN_BUILD_TIMEOUT_MS + 1)

  // Assert
  await assert.rejects(
    () => pending,
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'timeout',
  )
})

test('buildAndVerifyRustBinBinary classifies zero-record capture as workspace-runner with sideEffects unknown and cleans up its private folder', async (context) => {
  // Arrange
  const harness = await createBinBuildHarness(context)
  let registeredCleanup: (() => Promise<boolean>) | undefined
  const { spawner } = createBinBuildSpawner(harness, {
    capture: (control) => {
      // Cargo exited 0 without invoking Codebook's recorder (workspace runner took precedence).
      control.exit(0)
    },
  })

  // Act / Assert
  await assert.rejects(
    () =>
      buildAndVerifyRustBinBinary(
        { cargo: 'cargo', rustc: 'rustc' },
        harness.plan,
        new AbortController().signal,
        {
          spawner,
          clock: createLibraryClock(),
          env: { PATH: '/usr/bin', CARGO_HOME: harness.cargoHome },
          platform: 'darwin',
          homeDirectory: harness.outer,
          onCaptureFolderCreated: (cleanup) => {
            registeredCleanup = cleanup
          },
        },
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'workspace-runner' &&
      error.details?.sideEffects === 'unknown',
  )
  assert.ok(registeredCleanup)
  assert.equal(await registeredCleanup(), true)
})

test('buildAndVerifyRustBinBinary detects source file drift during build and binary hash drift after capture', async (context) => {
  // Arrange — source file modified while building
  const harness = await createBinBuildHarness(context)
  const { spawner } = createBinBuildSpawner(harness, {
    build: async (control) => {
      await writeFile(
        harness.plan.stops[0]!.realPath,
        'fn main() {\n    println!("changed");\n}\n',
      )
      control.stdout(
        artifactLine({
          packageId: harness.plan.packageId,
          name: 'fallow',
          kind: 'bin',
          srcPath: harness.plan.bin.srcRealPath,
          executable: harness.binary,
          test: false,
        }),
      )
      control.exit(0)
    },
  })

  // Act / Assert
  await assert.rejects(
    () =>
      buildAndVerifyRustBinBinary(
        { cargo: 'cargo', rustc: 'rustc' },
        harness.plan,
        new AbortController().signal,
        {
          spawner,
          clock: createLibraryClock(),
          env: { PATH: '/usr/bin', CARGO_HOME: harness.cargoHome },
          platform: 'darwin',
          homeDirectory: harness.outer,
        },
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'source-changed',
  )

  // Assert — verifyRustBinBinaryIdentity catches binary substitution
  const beforeStat = await stat(harness.binary)
  assert.equal(beforeStat.isFile(), true)
  await assert.rejects(
    () => verifyRustBinBinaryIdentity(harness.binary, '0'.repeat(64)),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_FAILED' &&
      error.details?.reason === 'binary-changed',
  )
})
