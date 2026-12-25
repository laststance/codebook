import { spawnSync } from 'node:child_process'
import { appendFile, writeFile } from 'node:fs/promises'

import type {
  BuildProcess,
  BuildProcessExit,
  BuildSpawner,
  BuildSpawnRequest,
} from '../../utils/buildProcessTypes'

import type { RustWorkspace } from './rustWorkspaceFixture'
import { RUST_TEST_NAME } from './rustWorkspaceFixture'

/** Which Rust command a spawn request is: `recorder` is the `rustc` compile of Codebook's environment recorder. */
export type RustCommandKind =
  'metadata' | 'build' | 'recorder' | 'capture' | 'list' | 'other'

/** What a scripted fake process can do. */
export type RustProcessControl = {
  request: BuildSpawnRequest
  stdout(text: string): void
  stderr(text: string): void
  exit(code: number | null): void
}

/** A script per command kind; a missing one runs the command's default (a clean answer for the fixture workspace). */
export type RustCommandScripts = Partial<
  Record<RustCommandKind, (control: RustProcessControl) => void | Promise<void>>
>

/**
 * Tells which Rust command a spawn request is, by its arguments.
 * @example rustCommandKind({ arguments: ['metadata', '--no-deps'] }) // => 'metadata'
 */
export function rustCommandKind(
  request: Pick<BuildSpawnRequest, 'arguments'>,
): RustCommandKind {
  const [first] = request.arguments
  if (first === 'metadata') return 'metadata'
  if (request.arguments.includes('codebook_rust_recorder')) return 'recorder'
  if (first === '--list') return 'list'
  if (first === 'test')
    return request.arguments.includes('--no-run') ? 'build' : 'capture'
  return 'other'
}

/**
 * One `compiler-artifact` line of `cargo test --no-run --message-format=json`; the package stands in `/ws` unless `manifestPath` says where.
 * @example artifactLine({ packageId, name: 'fallow_types', kind: 'lib', srcPath, executable }) // => '{"reason":"compiler-artifact",…}\n'
 */
export function artifactLine(artifact: {
  packageId: string
  name: string
  kind: string
  srcPath: string
  executable: string | null
  test?: boolean
  manifestPath?: string
}): string {
  return `${JSON.stringify({
    reason: 'compiler-artifact',
    package_id: artifact.packageId,
    manifest_path: artifact.manifestPath ?? '/ws/Cargo.toml',
    target: {
      kind: [artifact.kind],
      name: artifact.name,
      src_path: artifact.srcPath,
    },
    profile: { test: artifact.test ?? true },
    executable: artifact.executable,
    fresh: true,
  })}\n`
}

/** The arguments Cargo appends after its runner: the binary, then what follows `--` in the `cargo test` call. */
function argumentsAfterDashes(request: BuildSpawnRequest): string[] {
  const dashes = request.arguments.indexOf('--')
  return dashes === -1 ? [] : request.arguments.slice(dashes + 1)
}

/** One invocation of the capture's runner: the environment it saw, its working folder and the arguments Cargo appended. */
export type CaptureRecord = {
  environment: Record<string, string>
  folder: string
  arguments: string[]
}

/**
 * The runner array of the capture's `cargo test` request, from its `--config target.<key>.runner=[…]` argument (Codebook's key is `'cfg(all())'`).
 * @example captureRunner(request) // => ['/tmp/codebook-rust-environment-x/codebook-rust-recorder', '/tmp/codebook-rust-environment-x/record']
 */
export function captureRunner(request: BuildSpawnRequest): string[] {
  const runnerArgument = request.arguments.find((argument) =>
    /^target\.[^.]+\.runner=/.test(argument),
  )
  return JSON.parse(
    runnerArgument?.slice(runnerArgument.indexOf('=') + 1) ?? '[]',
  ) as string[]
}

/**
 * The record file Codebook names to its runner as the runner's last own argument.
 * @example captureRecordFile(request) // => '/tmp/codebook-rust-environment-x/record'
 */
export function captureRecordFile(request: BuildSpawnRequest): string {
  return captureRunner(request).at(-1) ?? ''
}

/**
 * Appends one record as Codebook's recorder appends it: `record`, the folder, the argument count, each argument, each `NAME=value`, `end`, every field NUL-terminated.
 * @param request - The capture's `cargo test` request; its runner names the record file.
 * @param record - What to record.
 */
export async function writeCaptureRecord(
  request: BuildSpawnRequest,
  record: CaptureRecord,
): Promise<void> {
  const fields = [
    'record',
    record.folder,
    String(record.arguments.length),
    ...record.arguments,
    ...Object.entries(record.environment).map(
      ([name, value]) => `${name}=${value}`,
    ),
    'end',
  ]
  await appendFile(
    captureRecordFile(request),
    fields.map((field) => `${field}\0`).join(''),
  )
}

/**
 * The program path a `rustc` request writes (its `-o` argument).
 * @example recorderOutputPath(request) // => '/tmp/codebook-rust-environment-x/codebook-rust-recorder'
 */
export function recorderOutputPath(request: BuildSpawnRequest): string {
  return request.arguments[request.arguments.indexOf('-o') + 1] ?? ''
}

/**
 * The environment a recorded program received, without `NODE_V8_COVERAGE`: while this test process collects coverage (the health check's c8 run, CI's coverage shards), Node copies that variable into every child it starts, whatever `env` says, and Cargo would never pass it.
 * @example withoutNodeCoverage({ A: '1', NODE_V8_COVERAGE: '/tmp/c' }) // => { A: '1' }
 */
export function withoutNodeCoverage(
  environment: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment).filter(([name]) => name !== 'NODE_V8_COVERAGE'),
  )
}

/**
 * What Cargo's runner sees for the fixture's test: Codebook's environment for Cargo plus Cargo's own variables and the repository's `[env]`; the package folder; the binary and its arguments.
 * @param workspace - The fixture workspace.
 * @param request - The capture's `cargo test` request.
 * @returns The record the default capture writes.
 */
export function cargoRunnerRecord(
  workspace: RustWorkspace,
  request: BuildSpawnRequest,
): CaptureRecord {
  const environment: Record<string, string> = {}
  for (const [name, value] of Object.entries(request.environment))
    if (value !== undefined) environment[name] = value
  return {
    environment: {
      ...environment,
      CARGO: '/Users/learner/.rustup/toolchains/1.100.0/bin/cargo',
      CARGO_MANIFEST_DIR: workspace.packageRoots['fallow-types'] ?? '',
      CARGO_PKG_NAME: 'fallow-types',
      RUST_MIN_STACK: '16777216',
    },
    folder: workspace.packageRoots['fallow-types'] ?? '',
    arguments: [workspace.binary, ...argumentsAfterDashes(request)],
  }
}

/**
 * Runs the capture's runner the way Cargo runs it: the runner array from `--config target.'cfg(all())'.runner=…` started directly (no shell, which would lose `DYLD_*` on a Mac with System Integrity Protection on), then the binary and the test's arguments, in the package folder, with Cargo's environment. Under a coverage run the program also receives `NODE_V8_COVERAGE` ({@link withoutNodeCoverage}).
 * @param control - The capture's fake `cargo test` process.
 * @param workspace - The fixture workspace.
 * @param cargoVariables - Variables Cargo and the repository's `[env]` add for the test.
 */
export function runCaptureRunner(
  control: RustProcessControl,
  workspace: RustWorkspace,
  cargoVariables: Record<string, string>,
): void {
  const [program = '', ...runnerArguments] = captureRunner(control.request)
  const environment: Record<string, string> = {}
  for (const [name, value] of Object.entries(control.request.environment))
    if (value !== undefined) environment[name] = value
  const result = spawnSync(
    program,
    [
      ...runnerArguments,
      workspace.binary,
      ...argumentsAfterDashes(control.request),
    ],
    {
      cwd: workspace.packageRoots['fallow-types'],
      env: { ...environment, ...cargoVariables },
    },
  )
  control.exit(result.status)
}

/** The default answer of each command for the fixture workspace: the metadata, one test artifact of `fallow-types`, a recorder program (a script that exits 0), the runner's record, the test list. */
function defaultScript(
  kind: RustCommandKind,
  workspace: RustWorkspace,
): (control: RustProcessControl) => void | Promise<void> {
  switch (kind) {
    case 'metadata':
      return (control): void => {
        control.stdout(`${workspace.metadataJson()}\n`)
        control.exit(0)
      }
    case 'build':
      return (control): void => {
        control.stdout(
          artifactLine({
            packageId: workspace.packageIds['fallow-types'] ?? '',
            name: 'fallow_types',
            kind: 'lib',
            srcPath: workspace.file('crates/types/src/lib.rs'),
            executable: workspace.binary,
          }),
        )
        control.stdout('{"reason":"build-finished","success":true}\n')
        control.exit(0)
      }
    case 'recorder':
      return async (control): Promise<void> => {
        await writeFile(
          recorderOutputPath(control.request),
          '#!/bin/sh\nexit 0\n',
          { mode: 0o755 },
        )
        control.exit(0)
      }
    case 'capture':
      return async (control): Promise<void> => {
        await writeCaptureRecord(
          control.request,
          cargoRunnerRecord(workspace, control.request),
        )
        control.exit(0)
      }
    case 'list':
      return (control): void => {
        control.stdout(
          `${RUST_TEST_NAME}: test\nlevenshtein::tests::closest_match_keeps_case: test\n`,
        )
        control.exit(0)
      }
    case 'other':
      return (control): void => control.exit(0)
  }
}

/**
 * A fake spawner for the Cargo, rustc and test-binary commands of a `rust-test` run: each request is answered by the test's script for its kind, else by a clean default for the fixture workspace.
 * @param workspace - The fixture workspace the defaults answer for.
 * @param scripts - Scripts replacing a kind's default.
 * @param options.endsOn - Which signal ends a process tree; `never` keeps it alive (a script's `exit` still ends it).
 * @returns The spawner, each request in order, each signal with the kind it reached. Each fake process has the pid 4100 plus its request's place (the first is 4101).
 * @example const cargo = createRustSpawner(workspace, { build: (control) => control.exit(101) })
 */
export function createRustSpawner(
  workspace: RustWorkspace,
  scripts: RustCommandScripts = {},
  options: { endsOn?: 'SIGTERM' | 'SIGKILL' | 'never' } = {},
) {
  const requests: BuildSpawnRequest[] = []
  const signals: Array<{ kind: RustCommandKind; signal: string }> = []
  const spawner: BuildSpawner = (request) => {
    requests.push(request)
    const kind = rustCommandKind(request)
    let treeIsGone = false
    let resolveExit = (_status: BuildProcessExit): void => undefined
    let resolveTree = (): void => undefined
    const exited = new Promise<BuildProcessExit>(
      (resolve) => (resolveExit = resolve),
    )
    const treeGone = new Promise<void>((resolve) => (resolveTree = resolve))
    const end = (status: BuildProcessExit): void => {
      treeIsGone = true
      resolveExit(status)
      resolveTree()
    }
    const fakeProcess: BuildProcess = {
      exited,
      treeGone,
      isTreeGone: () => treeIsGone,
      // The first request is pid 4101, the second 4102, and so on.
      pid: 4100 + requests.length,
      signalTree(signal) {
        signals.push({ kind, signal })
        if (signal === (options.endsOn ?? 'SIGTERM'))
          end({ code: null, signal })
      },
    }
    const control: RustProcessControl = {
      request,
      stdout: (text) => request.onOutput(text, 'stdout'),
      stderr: (text) => request.onOutput(text, 'stderr'),
      exit: (code) => end({ code, signal: null }),
    }
    void (scripts[kind] ?? defaultScript(kind, workspace))(control)
    return fakeProcess
  }
  return {
    spawner,
    requests,
    signals,
    /** The requests of one kind, in order. */
    requestsOf: (kind: RustCommandKind) =>
      requests.filter((request) => rustCommandKind(request) === kind),
  }
}
