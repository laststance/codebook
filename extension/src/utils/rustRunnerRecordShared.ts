import { realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'

import type { Named } from '../domainTypes'

import type { RustCommandEnd } from './runRustCommand'

const PRIVATE_FOLDER_WORDS = '<private folder>'

const UTF8_FIELD_DECODER = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true,
})

/** One invocation recorded by Codebook's Rust environment recorder binary. */
export type RustRunnerRecord = {
  cwd: string
  argv: string[]
  environment: Record<string, string>
}

/** Private paths masked out of Cargo/rustc stderr lines before reporting them. */
export type RustCapturePrivatePaths = {
  workspace: string
  folders: readonly string[]
}

/**
 * Replaces private capture folder paths with `<private folder>` and the workspace path with `.` in a Cargo or rustc line.
 *
 * Why it exists: keeps temporary capture directories and private user paths out of surfaced build/capture errors.
 * Called by {@link captureRustTestEnvironment} and {@link captureRustBinEnvironment}.
 *
 * @param line - Raw stderr line from Cargo or rustc.
 * @param paths - Workspace root and private capture folder spellings.
 * @returns Sanitized trimmed line.
 * @example shortenRustCapturePaths('error: failed in /repo/.cargo/config.toml', { workspace: '/repo', folders: [] }) // => 'error: failed in ./.cargo/config.toml'
 */
export function shortenRustCapturePaths(
  line: string,
  paths: RustCapturePrivatePaths,
): string {
  let shortened = line.trim()
  // Replace longer spellings first so canonical `/private/var/...` matches whole before `/var/...`.
  const folders = [...paths.folders].toSorted(
    (left, right) => right.length - left.length,
  )
  for (const folder of folders)
    shortened = shortened.replaceAll(folder, PRIVATE_FOLDER_WORDS)
  return shortened.replaceAll(paths.workspace, '.')
}

/**
 * Returns Cargo's last stderr line shortened via {@link shortenRustCapturePaths}, or `undefined` when Cargo wrote no stderr.
 * Called by {@link captureRustTestEnvironment} and {@link captureRustBinEnvironment}.
 *
 * @param end - Completed Cargo command state.
 * @param paths - Workspace root and private capture folder spellings.
 * @returns Shortened last stderr line, or `undefined`.
 * @example lastRustCaptureErrorLine(end, paths)
 */
export function lastRustCaptureErrorLine(
  end: RustCommandEnd,
  paths: RustCapturePrivatePaths,
): string | undefined {
  const line = end.stderrTail.at(-1)
  return line === undefined ? undefined : shortenRustCapturePaths(line, paths)
}

/**
 * Checks whether Cargo explicitly reported that it could never execute Codebook's recorder binary (`(never executed)`).
 *
 * Why it exists: distinguishes a failure before executing anything (`sideEffects: 'none'`) from an indeterminate execution failure.
 * Called by {@link captureRustTestEnvironment} and {@link captureRustBinEnvironment}.
 *
 * @param end - Completed Cargo command state.
 * @param recorder - Exact path to Codebook's recorder passed to Cargo.
 * @returns `true` only when Cargo's stderr proves the recorder never executed.
 * @example cargoNeverStartedRustRecorder(end, '/repo/target/.codebook-.../codebook-rust-recorder')
 */
export function cargoNeverStartedRustRecorder(
  end: RustCommandEnd,
  recorder: string,
): boolean {
  const command = `could not execute process \`${recorder} `
  return end.stderrTail.some(
    (line) =>
      line.includes(command) && line.trimEnd().endsWith('(never executed)'),
  )
}

/** Decodes one NUL-delimited field strictly as UTF-8, returning `undefined` on invalid byte sequences. */
function decodeUtf8Field(bytes: Uint8Array): string | undefined {
  try {
    return UTF8_FIELD_DECODER.decode(bytes)
  } catch {
    return undefined
  }
}

/** Splits a NUL-terminated buffer into decoded UTF-8 fields (`undefined` where bytes are non-UTF-8). */
function splitNulFields(bytes: Buffer): Array<string | undefined> {
  const fields: Array<string | undefined> = []
  let start = 0
  for (let end = bytes.indexOf(0); end !== -1; end = bytes.indexOf(0, start)) {
    fields.push(decodeUtf8Field(bytes.subarray(start, end)))
    start = end + 1
  }
  return fields
}

/** Parses a decimal ASCII count field written by the recorder. */
function decimalCount(field: string | undefined): number | undefined {
  if (field === undefined || !/^\d+$/.test(field)) return undefined
  const count = Number(field)
  return Number.isSafeInteger(count) ? count : undefined
}

/** Reads `count` UTF-8 argv fields starting at `from`. */
function readRunnerArguments(
  fields: ReadonlyArray<string | undefined>,
  from: number,
  count: number,
): string[] | undefined {
  const argv = fields.slice(from, from + count)
  if (argv.length !== count) return undefined
  return argv.every((field): field is string => field !== undefined)
    ? argv
    : undefined
}

/**
 * A place in the recorder's list of fields, counted from 0.
 * Made by {@link readRunnerEnvironment}, which stops there; no declared stop of a run is meant.
 * @example 5 // the `end` of a record with one argument and one variable
 */
type RecordFieldIndex = Named<number, 'RecordFieldIndex'>

/** Reads `KEY=VALUE` environment fields until the `end` marker. */
function readRunnerEnvironment(
  fields: ReadonlyArray<string | undefined>,
  from: number,
): { environment: Record<string, string>; stopIndex: RecordFieldIndex } {
  const entries: Array<[string, string]> = []
  let cursor = from
  for (; cursor < fields.length && fields[cursor] !== 'end'; cursor++) {
    const entry = fields[cursor] ?? ''
    const separator = entry.indexOf('=')
    if (separator > 0)
      entries.push([entry.slice(0, separator), entry.slice(separator + 1)])
  }
  return { environment: Object.fromEntries(entries), stopIndex: cursor }
}

/** Reads one complete `record ... end` sequence starting at `start`. */
function readRunnerRecord(
  fields: ReadonlyArray<string | undefined>,
  start: number,
): { record: RustRunnerRecord; next: number } | undefined {
  const cwd = fields[start + 1]
  const count = decimalCount(fields[start + 2])
  if (fields[start] !== 'record' || cwd === undefined || count === undefined)
    return undefined
  const argv = readRunnerArguments(fields, start + 3, count)
  if (!argv) return undefined
  const { environment, stopIndex } = readRunnerEnvironment(
    fields,
    start + 3 + count,
  )
  if (fields[stopIndex] !== 'end') return undefined
  return { record: { cwd, argv, environment }, next: stopIndex + 1 }
}

/**
 * Parses every NUL-terminated invocation record written by Codebook's compiled Rust environment recorder.
 *
 * Why it exists: both `rust-test` and `rust-bin` environment captures use the same recorder binary format (`record\0<cwd>\0<argc>\0<argv...>\0<KEY=VAL...>\0end\0`).
 * Called by {@link captureRustTestEnvironment} and {@link captureRustBinEnvironment}.
 *
 * @param bytes - Raw bytes read from the recorder's private record file.
 * @returns Ordered records, or `undefined` when the file is truncated or malformed.
 * @example parseRustRunnerRecords(Buffer.from('record\0/repo\0' + '1\0/bin/app\0A=1\0end\0'))
 */
export function parseRustRunnerRecords(
  bytes: Buffer,
): RustRunnerRecord[] | undefined {
  if (bytes.length > 0 && bytes.at(-1) !== 0) return undefined
  const fields = splitNulFields(bytes)
  const records: RustRunnerRecord[] = []
  for (let start = 0; start < fields.length;) {
    const read = readRunnerRecord(fields, start)
    if (!read) return undefined
    records.push(read.record)
    start = read.next
  }
  return records
}

/**
 * Classifies whether the recorded runner `argv` matches `executable` followed by `expectedArgs`, optionally resolving relative `argv[0]` against `recordCwd` (as `cargo run` passes from the repository root).
 *
 * Why it exists: distinguishes exact invocation (`exact`), composition with a workspace runner (`wrapped`), and unexpected targets or arguments (`other`).
 * Called by {@link captureRustTestEnvironment} and {@link captureRustBinEnvironment}.
 *
 * @param argv - Runner arguments after the record file path.
 * @param executable - Canonical compiled executable path.
 * @param expectedArgs - Expected arguments after the executable.
 * @param recordCwd - When provided, resolves a relative `argv[0]` against `recordCwd` before `realpath`.
 * @returns `'exact'`, `'wrapped'`, or `'other'`.
 * @example await classifyRustRunnerArgv(['target/debug/app'], '/repo/target/debug/app', [], '/repo') // => 'exact'
 */
export async function classifyRustRunnerArgv(
  argv: readonly string[],
  executable: string,
  expectedArgs: readonly string[],
  recordCwd?: string,
): Promise<'exact' | 'wrapped' | 'other'> {
  const programIndex = argv.length - expectedArgs.length - 1
  const endsWithExpected = expectedArgs.every(
    (argument, index) => argv[programIndex + 1 + index] === argument,
  )
  const program = argv[programIndex]
  if (programIndex < 0 || !endsWithExpected || program === undefined)
    return 'other'
  const resolvedProgram =
    recordCwd !== undefined && !isAbsolute(program)
      ? resolve(recordCwd, program)
      : program
  const canonicalProgram = await realpath(resolvedProgram).catch(
    () => undefined,
  )
  if (canonicalProgram !== executable) return 'other'
  return programIndex === 0 ? 'exact' : 'wrapped'
}
