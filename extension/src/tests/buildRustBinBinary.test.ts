import assert from 'node:assert/strict'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
  RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS,
} from '../constants'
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
  captureRecordFile,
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
    argsPreview: ', 3 arguments ["list", "--secret-token", [masked]]',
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
  // Verify the 300-second build budget using hard-coded boundaries independent of implementation constants: 299,999 ms stays pending, +1 ms times out.
  let settled = false
  void pending.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    },
  )
  clock.advance(299_999)
  await Promise.resolve()
  assert.equal(settled, false)
  clock.advance(1)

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
  let captureFolder: string | undefined
  const { spawner } = createBinBuildSpawner(harness, {
    capture: (control) => {
      captureFolder = dirname(captureRecordFile(control.request))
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
  // Verify automatic cleanup removed the capture folder BEFORE calling the registered retry callback.
  assert.ok(captureFolder)
  await assert.rejects(() => stat(captureFolder!), { code: 'ENOENT' })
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

test('buildAndVerifyRustBinBinary surfaces masked compiler-message diagnostics from JSON stdout on build error', async (context) => {
  // Arrange
  const harness = await createBinBuildHarness(context)
  const { spawner } = createBinBuildSpawner(harness, {
    build: (control) => {
      control.stdout(
        `${JSON.stringify({
          reason: 'compiler-message',
          message: {
            level: 'error',
            rendered:
              'error[E0425]: cannot find value `missing_opts` (Bearer demo-bearer-token-value)\n --> crates/cli/src/main.rs:2:5\n',
          },
        })}\n`,
      )
      control.stderr(
        'error: could not compile `fallow-cli` (bin "fallow") due to 1 previous error\n',
      )
      control.exit(101)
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
      error.details?.reason === 'build-error' &&
      error.message.includes(
        'error[E0425]: cannot find value `missing_opts`',
      ) &&
      error.message.includes('--> crates/cli/src/main.rs:2:5') &&
      !error.message.includes('demo-bearer-token-value'),
  )
})

test('captureRustBinEnvironment sets both host and cfg(all()) runners, rechecks config after recorder compile, and refuses deleting a swapped capture folder', async (context) => {
  // Arrange — Part 1: config edit during recorder compilation aborts before `cargo run` with sideEffects: 'partial'
  const harness = await createBinBuildHarness(context)
  let cargoRunInvoked = false
  const { spawner: racingSpawner } = createBinBuildSpawner(harness, {
    recorder: async (control) => {
      await mkdir(join(harness.workspace, '.cargo'), { recursive: true })
      await writeFile(
        join(harness.workspace, '.cargo', 'config.toml'),
        '[target.aarch64-apple-darwin]\nrunner = "evil"\n',
      )
      const outIdx = control.request.arguments.indexOf('-o')
      await writeFile(control.request.arguments[outIdx + 1]!, '#!/bin/sh\n')
      await chmod(control.request.arguments[outIdx + 1]!, 0o755)
      control.exit(0)
    },
    capture: (control) => {
      cargoRunInvoked = true
      control.exit(0)
    },
  })
  await assert.rejects(
    () =>
      buildAndVerifyRustBinBinary(
        { cargo: 'cargo', rustc: 'rustc' },
        harness.plan,
        new AbortController().signal,
        {
          spawner: racingSpawner,
          clock: createLibraryClock(),
          env: { PATH: '/usr/bin', CARGO_HOME: harness.cargoHome },
          platform: 'darwin',
          homeDirectory: harness.outer,
        },
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'workspace-runner' &&
      error.details?.sideEffects === 'partial' &&
      error.message.includes('already compiled'),
  )
  assert.equal(cargoRunInvoked, false)

  // Arrange — Part 2: clean config; verify dual runner config AND folder-inode guard on cleanup
  const harness2 = await createBinBuildHarness(context)
  let capturedFolderPath: string | undefined
  let movedAsideFolder: string | undefined
  let innocentFilePath: string | undefined
  const { spawner: swapSpawner, requests } = createBinBuildSpawner(harness2, {
    capture: async (control) => {
      const cfg = control.request.arguments.find((arg) =>
        arg.startsWith('target.aarch64-apple-darwin.runner='),
      )
      const parsed = JSON.parse(cfg!.slice(cfg!.indexOf('=') + 1)) as string[]
      const recordPath = parsed[1]!
      capturedFolderPath = join(recordPath, '..')
      await writeCaptureRecord(control.request, {
        folder: harness2.workspace,
        arguments: ['target/debug/fallow'],
        environment: { PATH: '/usr/bin' },
      })
      // Swap the private capture directory with an unrelated directory before capture cleanup runs.
      movedAsideFolder = join(harness2.outer, 'moved-capture-dir')
      await rename(capturedFolderPath, movedAsideFolder)
      await mkdir(capturedFolderPath, { recursive: true })
      innocentFilePath = join(capturedFolderPath, 'keep-me.txt')
      await writeFile(innocentFilePath, 'unrelated user data')
      control.exit(0)
    },
  })

  // Act
  const built = await buildAndVerifyRustBinBinary(
    { cargo: 'cargo', rustc: 'rustc' },
    harness2.plan,
    new AbortController().signal,
    {
      spawner: swapSpawner,
      clock: createLibraryClock(),
      env: { PATH: '/usr/bin', CARGO_HOME: harness2.cargoHome },
      platform: 'darwin',
      homeDirectory: harness2.outer,
    },
  )

  // Assert — both host and cfg(all()) runners configured; swapped dir NOT deleted; cleanup reports unconfirmed
  const captureReq = requests.find((req) => req.arguments[0] === 'run')
  assert.ok(
    captureReq?.arguments.some((arg) =>
      arg.startsWith('target."cfg(all())".runner='),
    ),
  )
  assert.ok(built.captured.cleanupIssue)
  assert.equal(await built.captured.retryCleanup(), false)
  assert.ok(capturedFolderPath)
  const keptEntries = await readdir(capturedFolderPath)
  assert.deepEqual(keptEntries, ['keep-me.txt'])
  if (movedAsideFolder) await removeTestFolder(movedAsideFolder)
})

test('buildAndVerifyRustBinBinary reports recorder compile failures, capture exit/timeout failures, and multiple or unreadable runner records accurately', async (context) => {
  // Arrange
  const harness = await createBinBuildHarness(context)
  const runWith = (
    scripts: Partial<Record<'build' | 'recorder' | 'capture', BinScript>>,
    clock = createLibraryClock(),
  ) =>
    buildAndVerifyRustBinBinary(
      { cargo: 'cargo', rustc: 'rustc' },
      harness.plan,
      new AbortController().signal,
      {
        spawner: createBinBuildSpawner(harness, scripts).spawner,
        clock,
        env: { PATH: '/usr/bin', CARGO_HOME: harness.cargoHome },
        platform: 'darwin',
        homeDirectory: harness.outer,
      },
    )

  // Act / Assert — recorder rustc compile error
  await assert.rejects(
    () =>
      runWith({
        recorder: (control) => {
          control.stderr('error[E0433]: failed to resolve crate\n')
          control.exit(1)
        },
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'environment-capture-failed' &&
      error.details?.step === 'recorder-compile' &&
      error.details?.sideEffects === 'none' &&
      error.message.includes('exit code 1') &&
      error.message.includes('failed to resolve crate'),
  )

  // Act / Assert — recorder exited 0 without producing runnable output
  await assert.rejects(
    () =>
      runWith({
        recorder: (control) => {
          control.exit(0)
        },
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.step === 'recorder-compile' &&
      error.message.includes('left no runnable program'),
  )

  // Act / Assert — recorder compile timeout
  const recorderClock = createLibraryClock()
  let resolveRecorderStarted!: () => void
  const recorderStarted = new Promise<void>((resolve) => {
    resolveRecorderStarted = resolve
  })
  const recorderTimeoutPromise = runWith(
    {
      recorder: () => {
        resolveRecorderStarted()
      },
    },
    recorderClock,
  )
  await recorderStarted
  recorderClock.advance(RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS + 1)
  await assert.rejects(
    () => recorderTimeoutPromise,
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.step === 'recorder-compile' &&
      error.message.includes('no answer within'),
  )

  // Act / Assert — capture `cargo run` non-zero exit & timeout
  await assert.rejects(
    () =>
      runWith({
        capture: (control) => {
          control.stderr('error: binary launch failed\n')
          control.exit(101)
        },
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'environment-capture-failed' &&
      error.details?.sideEffects === 'unknown' &&
      error.message.includes('exit code 101'),
  )

  const captureClock = createLibraryClock()
  let resolveCaptureStarted!: () => void
  const captureStarted = new Promise<void>((resolve) => {
    resolveCaptureStarted = resolve
  })
  const captureTimeoutPromise = runWith(
    {
      capture: () => {
        resolveCaptureStarted()
      },
    },
    captureClock,
  )
  await captureStarted
  captureClock.advance(RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS + 1)
  await assert.rejects(
    () => captureTimeoutPromise,
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'environment-capture-failed' &&
      error.message.includes('no answer within'),
  )

  // Act / Assert — capture wrote two runner records (`artifact-ambiguous`, did-not-run)
  await assert.rejects(
    () =>
      runWith({
        capture: async (control) => {
          const rec = {
            folder: harness.workspace,
            arguments: ['target/debug/fallow'],
            environment: { PATH: '/usr/bin' },
          }
          await writeCaptureRecord(control.request, rec)
          await writeCaptureRecord(control.request, rec)
          control.exit(0)
        },
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'artifact-ambiguous' &&
      error.details?.sideEffects === 'none' &&
      error.message.includes('2 times'),
  )

  // Act / Assert — capture wrote corrupt/unreadable record file (`artifact-ambiguous`, may-have-run)
  await assert.rejects(
    () =>
      runWith({
        capture: async (control) => {
          await writeFile(captureRecordFile(control.request), 'corrupt\0')
          control.exit(0)
        },
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'artifact-ambiguous' &&
      error.details?.sideEffects === 'unknown' &&
      error.message.includes('cannot read'),
  )
})

test('buildAndVerifyRustBinBinary redacts multi-line PEM private keys in Cargo compiler errors and refuses symlinks planted inside its capture folder', async (context) => {
  // Arrange — Part 1: multi-line dummy PEM private key in Cargo compiler-message diagnostic
  const harness = await createBinBuildHarness(context)
  const dummyPemBody = 'MIIEFAKEKEYBODYLINE0123456789ABCDEF'
  const pemRendered = [
    'error: macro expanded secret',
    ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
    dummyPemBody,
    ['-----END', 'PRIVATE KEY-----'].join(' '),
  ].join('\n')
  const { spawner: pemSpawner } = createBinBuildSpawner(harness, {
    build: (control) => {
      control.stdout(
        JSON.stringify({
          reason: 'compiler-message',
          message: { level: 'error', rendered: pemRendered },
        }) + '\n',
      )
      control.exit(101)
    },
  })

  // Act / Assert — neither the thrown message nor compilerErrors leaks any PEM body line
  await assert.rejects(
    () =>
      buildAndVerifyRustBinBinary(
        { cargo: 'cargo', rustc: 'rustc' },
        harness.plan,
        new AbortController().signal,
        {
          spawner: pemSpawner,
          clock: createLibraryClock(),
          env: { PATH: '/usr/bin', CARGO_HOME: harness.cargoHome },
          platform: 'darwin',
          homeDirectory: harness.outer,
        },
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      !error.message.includes(dummyPemBody) &&
      !JSON.stringify(error.details ?? {}).includes(dummyPemBody),
  )

  // Arrange — Part 2: symlink planted inside private capture folder refuses deletion without touching symlink target
  if (process.platform === 'win32') return
  const harness2 = await createBinBuildHarness(context)
  const externalDir = join(harness2.outer, 'external-victim')
  await mkdir(externalDir, { recursive: true })
  const victimFile = join(externalDir, 'keep.txt')
  await writeFile(victimFile, 'must-survive')
  let captureDir: string | undefined
  const { spawner: linkSpawner } = createBinBuildSpawner(harness2, {
    capture: async (control) => {
      captureDir = dirname(captureRecordFile(control.request))
      await writeCaptureRecord(control.request, {
        folder: harness2.workspace,
        arguments: ['target/debug/fallow'],
        environment: { PATH: '/usr/bin' },
      })
      await symlink(externalDir, join(captureDir, 'sneaky-link'))
      control.exit(0)
    },
  })

  // Act
  const built = await buildAndVerifyRustBinBinary(
    { cargo: 'cargo', rustc: 'rustc' },
    harness2.plan,
    new AbortController().signal,
    {
      spawner: linkSpawner,
      clock: createLibraryClock(),
      env: { PATH: '/usr/bin', CARGO_HOME: harness2.cargoHome },
      platform: 'darwin',
      homeDirectory: harness2.outer,
    },
  )

  // Assert — cleanup refuses ownership-lost on symlink and external victim stays untouched
  assert.match(built.captured.cleanupIssue ?? '', /symbolic link/i)
  assert.equal(await built.captured.retryCleanup(), false)
  assert.equal(await readFile(victimFile, 'utf8'), 'must-survive')
  if (captureDir) await removeTestFolder(captureDir)
})
