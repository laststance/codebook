import { lstat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  RUST_TEST_ENVIRONMENT_CAPTURE_MAX_LINE_BYTES,
  RUST_TEST_ENVIRONMENT_CAPTURE_MAX_STDOUT_BYTES,
  RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS,
} from '../constants'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildRustEnvironment } from './buildRustEnvironment'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'

/**
 * The source of Codebook's environment recorder: Cargo starts it as the test runner, in place of the test binary, and it appends one record of what Cargo would give the test to the record file Codebook created, then exits without running anything.
 * One record is NUL-terminated fields: `record`, the physical working folder (`getcwd`), the number of arguments after its own, each of them (the test binary and the test's arguments), each `NAME=value` of its environment, `end`; every field holds the raw bytes the system gave the recorder, so a value that is not UTF-8 is not changed. It adds no variable of its own, appends with one write, opens only an existing regular file and never creates one.
 * A program the learner's own toolchain built is not restricted by macOS System Integrity Protection, which removes every `DYLD_*` variable when a protected program such as `/bin/sh` starts; so the record holds the dynamic library path Cargo sets. Std only, edition 2021, no `unsafe`, Unix only: Windows never runs a Rust test in this version.
 */
export const RUST_ENVIRONMENT_RECORDER_SOURCE = `//! Codebook's environment recorder: Cargo starts it in place of the test binary.
//! It appends one record of what Cargo would give the test to the record file
//! named by its first argument, then exits without running anything.
use std::env;
use std::fs::OpenOptions;
use std::io::Write;
use std::os::unix::ffi::OsStrExt;
use std::process;

/// Appends one NUL-terminated field to the record.
fn push_field(record: &mut Vec<u8>, field: &[u8]) {
    record.extend_from_slice(field);
    record.push(0);
}

fn main() {
    let mut arguments = env::args_os().skip(1);
    let record_path = match arguments.next() {
        Some(path) => path,
        None => process::exit(2),
    };
    let folder = match env::current_dir() {
        Ok(folder) => folder,
        Err(_) => process::exit(3),
    };
    let program_arguments: Vec<_> = arguments.collect();
    let mut record = Vec::new();
    push_field(&mut record, b"record");
    push_field(&mut record, folder.as_os_str().as_bytes());
    push_field(&mut record, program_arguments.len().to_string().as_bytes());
    for argument in &program_arguments {
        push_field(&mut record, argument.as_bytes());
    }
    for (name, value) in env::vars_os() {
        let mut entry = name.as_bytes().to_vec();
        entry.push(b'=');
        entry.extend_from_slice(value.as_bytes());
        push_field(&mut record, &entry);
    }
    push_field(&mut record, b"end");
    // Only the regular file Codebook created is appended to; nothing is created.
    let mut file = match OpenOptions::new().append(true).open(&record_path) {
        Ok(file) => file,
        Err(_) => process::exit(4),
    };
    match file.metadata() {
        Ok(metadata) if metadata.is_file() => {}
        _ => process::exit(5),
    }
    match file.write_all(&record) {
        Ok(()) => process::exit(0),
        Err(_) => process::exit(6),
    }
}
`

/** The recorder's file name in the capture's private folder: the program `rustc` writes, and its source with `.rs`. */
const RECORDER_FILE_NAME = 'codebook-rust-recorder'

/** How the recorder's compile ended: the program to name as Cargo's runner, or why there is none. */
export type RecorderCompile =
  /** `rustc` exited 0 with its process tree gone and left a runnable program at `recorder`. */
  | { status: 'compiled'; recorder: string }
  /** The run's stop ended the compile, or came before it started. */
  | { status: 'cancelled'; end: RustCommandEnd }
  /** The source could not be written into the private folder, so `rustc` never started. */
  | { status: 'failed'; failure: 'source-unwritable' }
  /** `rustc` did not exit 0 with its tree gone (`compiler-ended`), or exited so and left no runnable program (`output-not-runnable`). */
  | {
      status: 'failed'
      failure: 'compiler-ended' | 'output-not-runnable'
      end: RustCommandEnd
    }

/** What one compile needs: the probed `rustc`, the folder it runs in, the private folder it writes into, and the run's signal. */
type RecorderCompileInput = {
  /** The absolute `rustc` path the toolchain probe kept ({@link probeRustToolchain}). */
  rustcExecutable: string
  /** The repository's folder: run there, rustup's proxy picks the toolchain the workspace pins. */
  workspace: string
  /** The capture's private folder (mode 0700), which receives the source, the program and rustc's temporary files. */
  folder: string
  signal: AbortSignal
}

/** Dependencies injectable into {@link compileRustEnvironmentRecorder}. */
type RecorderCompileDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
}

/**
 * Says whether a path is a regular file, not a link, that its owner may run.
 * @example await isOwnRunnableFile('/repo/target/.codebook-rust-environment-x/codebook-rust-recorder') // => true
 */
async function isOwnRunnableFile(path: string): Promise<boolean> {
  const status = await lstat(path).catch(() => undefined)
  return Boolean(status?.isFile() && (status.mode & 0o100) !== 0)
}

/**
 * Compiles Codebook's environment recorder ({@link RUST_ENVIRONMENT_RECORDER_SOURCE}) with the probed `rustc` into the capture's private folder.
 *
 * Why it exists: Cargo's runner must be a program the system hands every variable Cargo sets, `DYLD_*` included, which a protected shell never receives on a Mac with System Integrity Protection on; a program the workspace's own toolchain builds is such a program, on every system.
 * Called by {@link captureRustTestEnvironment} once per run, after the build and before the capture's `cargo test`.
 * The compile runs in the repository's folder with the run's allowlisted environment ({@link buildRustEnvironment}) and `TMPDIR` set to the private folder, so the program, its object files and the compiler's and linker's ordinary temporary output stay in that folder, which the caller removes; rustc writes no incremental cache without `-C incremental`. It is bounded by {@link RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS} and its process tree is ended and confirmed by {@link runRustCommand}, which starts nothing when the run is already stopped.
 *
 * @param input - The probed `rustc`, the repository's folder, the private folder and the run's signal.
 * @param deps - Injectable spawner, clock and editor environment.
 * @returns The recorder's path, or how the compile ended without one ({@link RecorderCompile}); this function throws no refusal of its own.
 *
 * @example
 * ```ts
 * await compileRustEnvironmentRecorder({ rustcExecutable: '/Users/u/.cargo/bin/rustc', workspace: '/repo', folder, signal })
 * // => { status: 'compiled', recorder: '/repo/target/.codebook-rust-environment-x/codebook-rust-recorder' }
 * ```
 */
export async function compileRustEnvironmentRecorder(
  input: RecorderCompileInput,
  deps: RecorderCompileDependencies = {},
): Promise<RecorderCompile> {
  const source = join(input.folder, `${RECORDER_FILE_NAME}.rs`)
  const recorder = join(input.folder, RECORDER_FILE_NAME)
  const isWritten = await writeFile(source, RUST_ENVIRONMENT_RECORDER_SOURCE, {
    flag: 'wx',
    mode: 0o600,
  }).then(
    () => true,
    () => false,
  )
  if (!isWritten) return { status: 'failed', failure: 'source-unwritable' }
  const end = await runRustCommand({
    executable: input.rustcExecutable,
    arguments: [
      '--edition',
      '2021',
      '--crate-type',
      'bin',
      '--crate-name',
      'codebook_rust_recorder',
      '-C',
      'debuginfo=0',
      '-o',
      recorder,
      source,
    ],
    cwd: input.workspace,
    environment: {
      ...buildRustEnvironment(deps.env ?? process.env),
      TMPDIR: input.folder,
    },
    timeoutMs: RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS,
    signal: input.signal,
    maxLineBytes: RUST_TEST_ENVIRONMENT_CAPTURE_MAX_LINE_BYTES,
    maxStdoutBytes: RUST_TEST_ENVIRONMENT_CAPTURE_MAX_STDOUT_BYTES,
    onStdoutLine: () => undefined,
    spawner: deps.spawner,
    clock: deps.clock,
  })
  if (end.ending === 'cancelled') return { status: 'cancelled', end }
  if (end.ending !== 'exited' || end.exit?.code !== 0 || !end.treeEnded)
    return { status: 'failed', failure: 'compiler-ended', end }
  // An exit 0 proves nothing about the output: Cargo would fail to start a missing or unrunnable runner.
  if (!(await isOwnRunnableFile(recorder)))
    return { status: 'failed', failure: 'output-not-runnable', end }
  return { status: 'compiled', recorder }
}
