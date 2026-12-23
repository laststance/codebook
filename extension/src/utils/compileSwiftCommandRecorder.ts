import { link, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  SWIFT_COMMAND_MAX_LINE_BYTES,
  SWIFT_COMMAND_MAX_STDOUT_BYTES,
  SWIFT_RECORDER_COMPILE_TIMEOUT_MS,
  SWIFT_RECORDER_HOLD_SECONDS,
} from '../constants'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { isOwnRunnableFile } from './isOwnRunnableFile'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'
import { SWIFT_COMMAND_RECORDER_SOURCE } from './swiftCommandRecorderSource'

/** The names under which the recorder stands first on `PATH`; the first is the one the compiler writes. */
const RECORDER_NAMES = ['swiftc', 'swift', 'xcodebuild', 'xcrun'] as const

/** Codebook's recorder, ready for one recording. */
export type SwiftCommandRecorder = {
  /** The folder that goes first on `PATH`. */
  toolsFolder: string
  /** The recorder's own file, to recognize the copy it leaves where the program would go. */
  recorder: string
  /** The file the recorder appends to. */
  recordFile: string
  /** The file whose appearance tells the recorder that Codebook accepts the recorded compile. */
  acceptedFile: string
}

/** How the recorder's compile ended. */
type SwiftRecorderCompile =
  | { status: 'compiled'; recorder: SwiftCommandRecorder }
  | { status: 'failed'; end?: RustCommandEnd }

/** Writes a path as a C string literal: every byte outside printable ASCII, a quote and a backslash as an octal escape. */
function cString(text: string): string {
  const escaped = [...Buffer.from(text, 'utf8')]
    .map((byte) =>
      byte >= 0x20 && byte < 0x7f && byte !== 0x22 && byte !== 0x5c
        ? String.fromCharCode(byte)
        : `\\${byte.toString(8).padStart(3, '0')}`,
    )
    .join('')
  return `"${escaped}"`
}

/**
 * Compiles Codebook's command recorder ({@link SWIFT_COMMAND_RECORDER_SOURCE}) with the toolchain's `clang` and lays it out under its four names.
 * Why it exists: the recorder must be a program the system hands every variable the command sets, and one file that can stand in for the compiler and for the program it builds.
 * Called by {@link recordSwiftCommand} once per run.
 * @param input - The run's private folder (canonical, mode 0700), the canonical repository root, the environment and the run's signal.
 * @param deps - Stand-ins for tests.
 * @returns The recorder, or how its compile ended without one.
 * @example await compileSwiftCommandRecorder({ folder: '/private/var/…/codebook-swift-x', workspace: '/repo', environment, signal }) // => { status: 'compiled', recorder: { toolsFolder: '…/tools', … } }
 */
export async function compileSwiftCommandRecorder(
  input: {
    folder: string
    workspace: string
    environment: Readonly<Record<string, string>>
    signal: AbortSignal
  },
  deps: { spawner?: BuildSpawner; clock?: BuildClock } = {},
): Promise<SwiftRecorderCompile> {
  const toolsFolder = join(input.folder, 'tools')
  const recorder: SwiftCommandRecorder = {
    toolsFolder,
    recorder: join(toolsFolder, RECORDER_NAMES[0]),
    recordFile: join(input.folder, 'record'),
    acceptedFile: join(input.folder, 'accepted'),
  }
  const source = join(input.folder, 'recorder.c')
  await mkdir(toolsFolder, { mode: 0o700 })
  for (const [path, text] of [
    [source, SWIFT_COMMAND_RECORDER_SOURCE],
    [recorder.recordFile, ''],
  ] as const)
    await writeFile(path, text, { flag: 'wx', mode: 0o600 })
  const definitions = {
    CODEBOOK_RECORD: cString(recorder.recordFile),
    CODEBOOK_ACCEPTED: cString(recorder.acceptedFile),
    CODEBOOK_TOOLS: cString(toolsFolder),
    CODEBOOK_WORKSPACE: cString(input.workspace),
    CODEBOOK_HOLD_SECONDS: String(SWIFT_RECORDER_HOLD_SECONDS),
  }
  const end = await runRustCommand({
    executable: '/usr/bin/xcrun',
    arguments: [
      'clang',
      ...Object.entries(definitions).map(
        ([name, value]) => `-D${name}=${value}`,
      ),
      '-o',
      recorder.recorder,
      source,
    ],
    cwd: input.folder,
    environment: { ...input.environment, TMPDIR: input.folder },
    timeoutMs: SWIFT_RECORDER_COMPILE_TIMEOUT_MS,
    signal: input.signal,
    maxLineBytes: SWIFT_COMMAND_MAX_LINE_BYTES,
    maxStdoutBytes: SWIFT_COMMAND_MAX_STDOUT_BYTES,
    onStdoutLine: () => undefined,
    ...deps,
  })
  if (end.ending !== 'exited' || end.exit?.code !== 0 || !end.treeEnded)
    return { status: 'failed', end }
  if (!(await isOwnRunnableFile(recorder.recorder)))
    return { status: 'failed', end }
  for (const name of RECORDER_NAMES.slice(1))
    await link(recorder.recorder, join(toolsFolder, name))
  return { status: 'compiled', recorder }
}
