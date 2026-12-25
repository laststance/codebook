import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { RUST_BIN_CARGO_CONFIG_MAX_BYTES } from '../constants'
import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type {
  BuildProcess,
  BuildProcessExit,
  BuildSpawner,
} from '../utils/buildProcessTypes'
import {
  assertSafeRustBinCargoConfig,
  probeRustHostTriple,
} from '../utils/checkRustBinCargoConfig'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { removeTestFolder } from './utils/removeTestFolder'

function fakeRustcSpawner(
  behavior: (emit: {
    stdout: (text: string) => void
    stderr: (text: string) => void
    exit: (code: number | null) => void
  }) => void,
): BuildSpawner {
  return (request) => {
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
      pid: 4242,
      exited,
      treeGone,
      signalTree: () => {
        finish(null)
      },
      isTreeGone: () => done,
    }
    queueMicrotask(() => {
      behavior({
        stdout: (text) => request.onOutput(text, 'stdout'),
        stderr: (text) => request.onOutput(text, 'stderr'),
        exit: finish,
      })
    })
    return child
  }
}

test('probeRustHostTriple parses the host line from rustc -vV', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-triple-')))
  context.after(() => removeTestFolder(root))
  const spawner = fakeRustcSpawner(({ stdout, exit }) => {
    stdout('rustc 1.100.0 (0ef1bc386 2026-11-09)\n')
    stdout('host: aarch64-apple-darwin\n')
    stdout('release: 1.100.0\n')
    exit(0)
  })

  // Act
  const triple = await probeRustHostTriple(
    'rustc',
    root,
    new AbortController().signal,
    { spawner, clock: createLibraryClock(), env: { PATH: '/usr/bin' } },
  )

  // Assert
  assert.equal(triple, 'aarch64-apple-darwin')
})

test('probeRustHostTriple fails with sideEffects none when rustc -vV omits host', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-triple-')))
  context.after(() => removeTestFolder(root))
  const spawner = fakeRustcSpawner(({ stdout, exit }) => {
    stdout('rustc 1.100.0\n')
    exit(0)
  })

  // Act / Assert
  await assert.rejects(
    () =>
      probeRustHostTriple('rustc', root, new AbortController().signal, {
        spawner,
        clock: createLibraryClock(),
        env: { PATH: '/usr/bin' },
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'environment-capture-failed' &&
      error.details?.step === 'host-triple' &&
      error.details?.sideEffects === 'none',
  )
})

// protects=a repository that pins a toolchain rustup has to install first (oxc's 1.101.0) starts, and one that rustup cannot install says so; fails_when=the install is cut off after the probe's five seconds, or the refusal hides rustup's words
test('the host triple waits for rustup to install a pinned toolchain and names what rustup answered', async () => {
  // Arrange
  const clock = createLibraryClock()
  let control: Parameters<Parameters<typeof fakeRustcSpawner>[0]>[0] | undefined
  const probing = probeRustHostTriple(
    'rustc',
    '/repo',
    new AbortController().signal,
    {
      spawner: fakeRustcSpawner((started) => {
        control = started
        started.stderr("info: downloading component 'rustc'\n")
      }),
      clock,
      env: {},
    },
  )
  await waitUntil(() => control !== undefined, 'rustc started', 5_000)
  await clock.advance(60_000)
  control?.stdout('host: aarch64-apple-darwin\n')
  control?.exit(0)

  // Act
  const triple = await probing
  const failure = await probeRustHostTriple(
    'rustc',
    '/repo',
    new AbortController().signal,
    {
      spawner: fakeRustcSpawner(({ stderr, exit }) => {
        stderr(
          "error: missing manifest in toolchain '1.101.0'\nhelp: try reinstalling\n",
        )
        exit(1)
      }),
      clock,
      env: {},
    },
  ).catch((error: unknown) => error)

  // Assert
  assert.equal(triple, 'aarch64-apple-darwin')
  assert.ok(failure instanceof StudyError)
  assert.equal(
    failure.message,
    "Codebook could not read the host target triple from `rustc -vV`, so nothing was built or run. It answered: error: missing manifest in toolchain '1.101.0'. Ask the learner to run `rustup show` once in the repository's terminal so rustup installs the toolchain it pins, then start the run again.",
  )
})

test('assertSafeRustBinCargoConfig allows a workspace with no runner and host-matching build.target', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-cfg-')))
  context.after(() => removeTestFolder(root))
  const workspace = join(root, 'repo')
  const cargoHome = join(root, 'cargo-home')
  await mkdir(join(workspace, '.cargo'), { recursive: true })
  await mkdir(cargoHome, { recursive: true })
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    '[build]\ntarget = "aarch64-apple-darwin"\n[env]\nRUST_MIN_STACK = "16777216"\n',
  )

  // Act / Assert
  await assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
    env: { CARGO_HOME: cargoHome },
    homeDirectory: root,
  })
})

test('assertSafeRustBinCargoConfig refuses workspace target.*.runner with sideEffects none', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-cfg-')))
  context.after(() => removeTestFolder(root))
  const workspace = join(root, 'repo')
  const cargoHome = join(root, 'cargo-home')
  await mkdir(join(workspace, '.cargo'), { recursive: true })
  await mkdir(cargoHome, { recursive: true })
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    '[target.aarch64-apple-darwin]\nrunner = "env"\n',
  )

  // Act / Assert
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'workspace-runner' &&
      error.details?.sideEffects === 'none',
  )
})

test('assertSafeRustBinCargoConfig refuses ancestor and CARGO_HOME target runners before building', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-cfg-')))
  context.after(() => removeTestFolder(root))
  const workspace = join(root, 'parent', 'repo')
  const cargoHome = join(root, 'cargo-home')
  await mkdir(workspace, { recursive: true })
  await mkdir(join(root, 'parent', '.cargo'), { recursive: true })
  await mkdir(cargoHome, { recursive: true })
  await writeFile(
    join(root, 'parent', '.cargo', 'config'),
    '[target."cfg(all())"]\nrunner = ["wrapper"]\n',
  )

  // Act / Assert — ancestor .cargo/config caught
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'workspace-runner' &&
      error.details?.sideEffects === 'none',
  )

  // Arrange — clean ancestor, runner in CARGO_HOME/config.toml
  await writeFile(join(root, 'parent', '.cargo', 'config'), '[net]\n')
  await writeFile(
    join(cargoHome, 'config.toml'),
    '[target.x86_64-unknown-linux-gnu]\nrunner = "qemu-x86_64"\n',
  )

  // Act / Assert — CARGO_HOME runner caught
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_BUILD_FAILED' &&
      error.details?.reason === 'workspace-runner' &&
      error.details?.sideEffects === 'none',
  )
})

test('assertSafeRustBinCargoConfig refuses cross-target build.target string and array forms', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-cfg-')))
  context.after(() => removeTestFolder(root))
  const workspace = join(root, 'repo')
  const cargoHome = join(root, 'cargo-home')
  await mkdir(join(workspace, '.cargo'), { recursive: true })
  await mkdir(cargoHome, { recursive: true })
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    '[build]\ntarget = "wasm32-unknown-unknown"\n',
  )

  // Act / Assert — string form
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cross-target' &&
      error.details?.sideEffects === 'none',
  )

  // Arrange — array form with host + foreign target
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    '[build]\ntarget = ["aarch64-apple-darwin", "wasm32-unknown-unknown"]\n',
  )

  // Act / Assert — array form
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cross-target' &&
      error.details?.sideEffects === 'none',
  )
})

test('assertSafeRustBinCargoConfig fails closed on invalid TOML, oversized configs, and include directives', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-cfg-')))
  context.after(() => removeTestFolder(root))
  const workspace = join(root, 'repo')
  const cargoHome = join(root, 'cargo-home')
  await mkdir(join(workspace, '.cargo'), { recursive: true })
  await mkdir(cargoHome, { recursive: true })

  // Malformed TOML
  await writeFile(join(workspace, '.cargo', 'config.toml'), '[build\nnot-toml')
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cargo-config-unreadable',
  )

  // Top-level include directive
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    'include = ["extra.toml"]\n',
  )
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cargo-config-unreadable',
  )

  // Oversized config file
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    `# ${'a'.repeat(RUST_BIN_CARGO_CONFIG_MAX_BYTES + 16)}\n`,
  )
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cargo-config-unreadable',
  )
})

test('assertSafeRustBinCargoConfig honors per-dir config over config.toml and nearest-dir scalar build.target override', async (context) => {
  // Arrange — ancestor sets foreign build.target, workspace has BOTH extensionless `config` (host triple) and `config.toml` (foreign triple, ignored by Cargo)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-cfg-')))
  context.after(() => removeTestFolder(root))
  const parent = join(root, 'parent')
  const workspace = join(parent, 'repo')
  const cargoHome = join(root, 'cargo-home')
  await mkdir(join(parent, '.cargo'), { recursive: true })
  await mkdir(join(workspace, '.cargo'), { recursive: true })
  await mkdir(cargoHome, { recursive: true })
  await writeFile(
    join(parent, '.cargo', 'config.toml'),
    '[build]\ntarget = "wasm32-unknown-unknown"\n',
  )
  await writeFile(
    join(workspace, '.cargo', 'config'),
    '[build]\ntarget = "aarch64-apple-darwin"\n',
  )
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    '[build]\ntarget = "wasm32-unknown-unknown"\n',
  )

  // Act / Assert — workspace `config` wins over sibling `config.toml` and overrides ancestor scalar target
  await assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
    env: { CARGO_HOME: cargoHome },
    homeDirectory: root,
  })

  // Arrange — Cargo merges array targets across levels, so an ancestor foreign array target still triggers refusal
  await writeFile(
    join(parent, '.cargo', 'config.toml'),
    '[build]\ntarget = ["wasm32-unknown-unknown"]\n',
  )
  await writeFile(
    join(workspace, '.cargo', 'config'),
    '[build]\ntarget = ["aarch64-apple-darwin"]\n',
  )

  // Act / Assert
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
        stage: 'post-build',
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cross-target' &&
      error.details?.sideEffects === 'partial' &&
      error.message.includes('already compiled'),
  )
})

test('assertSafeRustBinCargoConfig refuses a POSIX FIFO config path without blocking', async (context) => {
  if (process.platform === 'win32') return
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-fifo-')))
  context.after(() => removeTestFolder(root))
  const workspace = join(root, 'repo')
  const cargoHome = join(root, 'cargo-home')
  await mkdir(join(workspace, '.cargo'), { recursive: true })
  await mkdir(cargoHome, { recursive: true })
  const fifoPath = join(workspace, '.cargo', 'config.toml')
  execFileSync('mkfifo', [fifoPath])

  // Act / Assert — nonblocking open rejects immediately instead of hanging
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cargo-config-unreadable',
  )
})

test('assertSafeRustBinCargoConfig treats Cargo host-tuple scalar and array entries as the host target', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-ht-')))
  context.after(() => removeTestFolder(root))
  const workspace = join(root, 'repo')
  const cargoHome = join(root, 'cargo-home')
  await mkdir(join(workspace, '.cargo'), { recursive: true })
  await mkdir(cargoHome, { recursive: true })

  // Act / Assert — scalar "host-tuple" accepted
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    '[build]\ntarget = "host-tuple"\n',
  )
  await assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
    env: { CARGO_HOME: cargoHome },
    homeDirectory: root,
  })

  // Act / Assert — array ["host-tuple", hostTriple] accepted
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    '[build]\ntarget = ["host-tuple", "aarch64-apple-darwin"]\n',
  )
  await assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
    env: { CARGO_HOME: cargoHome },
    homeDirectory: root,
  })

  // Act / Assert — array ["host-tuple", foreign] still refused as cross-target
  await writeFile(
    join(workspace, '.cargo', 'config.toml'),
    '[build]\ntarget = ["host-tuple", "wasm32-unknown-unknown"]\n',
  )
  await assert.rejects(
    () =>
      assertSafeRustBinCargoConfig(workspace, 'aarch64-apple-darwin', {
        env: { CARGO_HOME: cargoHome },
        homeDirectory: root,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'cross-target',
  )
})
