import { readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

import {
  BASH_SCRIPT_FILE_LIMIT_BYTES,
  BASH_SOURCED_COPY_MIN_CHARS,
  type BASH_STOP_DOUBTS,
} from './constants'
import type { BashFileReport, BashStopReport } from './pausedBashShell'
import { sha256 } from './runtimeSupport/utils/sha256'

/** Why Codebook cannot say which text ran at a line; each word has one sentence in {@link describeBashStopDoubt}. */
export type BashStopDoubt = (typeof BASH_STOP_DOUBTS)[number]

/** The file Bash read under a name, with the text it had right after the read. */
type ReadFile = {
  /** The file itself, by its real path. */
  readonly readPath: string
  /** The file whose lines these are: the cited original of a copy, else the file itself. */
  readonly path: string
  readonly hash: string
}

/** What was read under a name, the one Bash gives in `BASH_SOURCE`, as the script wrote it; without a file when it was gone at once or is none. */
type ReadName = { readonly name: string; readonly file: ReadFile | undefined }

/** What one report says about the names of files. */
type FileReport = {
  /** Read for certain: Bash stood inside the file, or its functions are there for the first time. */
  readonly seen: ReadName[]
  /** Known before, and leading to a file from this folder: read again, or not. */
  readonly possible: ReadName[]
}

/** What was read under the name of a frame's file: the file with the hash of its text, or why that cannot be said. */
export type BashFrameFile =
  { path: string; hash: string } | { doubt: BashStopDoubt; paths: string[] }

/** Devices and descriptors (`/dev/fd/63` of a `source <( … )`) name another thing in Codebook's process. */
const NO_REPOSITORY_FILE = /^\/(?:dev|proc)\//

/** The real path of an existing file, as the disk spells it: macOS opens `lib.sh` for the name `Lib.sh` too, and the plain `realpathSync` keeps that name. */
export function realPathOf(path: string): string | undefined {
  try {
    return realpathSync.native(path)
  } catch {
    return undefined
  }
}

/** The text of a plain file; `undefined` for anything else and for a file above the size of a script. */
export function readBashFile(path: string): string | undefined {
  try {
    const file = statSync(path)
    return file.isFile() && file.size <= BASH_SCRIPT_FILE_LIMIT_BYTES
      ? readFileSync(path, 'utf8')
      : undefined
  } catch {
    return undefined
  }
}

/** Why the reads under one name leave open which text runs; `undefined` when all of them found the same. */
function doubtBetween(
  first: ReadFile,
  seen: readonly ReadFile[],
  possible: readonly ReadFile[],
): BashStopDoubt | undefined {
  const isOther = ({ path, hash }: ReadFile): boolean =>
    path !== first.path || hash !== first.hash
  if (seen.some(isOther)) return 'two-files'
  const others = possible.filter(isOther)
  if (others.length === 0) return undefined
  return others.some(({ readPath }) => readPath !== first.readPath)
    ? 'which-file'
    : 'text-changed'
}

/** The names of files in the shell's list of functions, one `name line file` per row. */
function filesOfFunctions(table: string): string[] {
  return [
    ...new Set(
      table.split('\n').flatMap((row) => {
        const file = /^\S+ \d+ (.+)$/.exec(row)?.[1]
        return file === undefined ? [] : [file]
      }),
    ),
  ]
}

/**
 * The files the shells of one run read, and the rule that says which file a frame stands in and which text of it ran.
 *
 * Why it exists: Bash keeps a function under the name its file was read by (`BASH_SOURCE`), and that name says neither the folder it was relative to nor which text the file held then. A frame has a file only by what was seen:
 * - An absolute name is that file. A relative name is the file that was seen to be read under it: Bash stood inside it, or its functions were there for the first time.
 * - The text that ran is the one the read was reported with; {@link BashBreakpoints} compares it with the file as it is at the stop.
 * - Once something else was read under the name, or may have been (another file, or another text of this one), no stop in a file of that name counts any more. Nothing chooses between the two.
 * - Nobody sees what a trap handler reads, or in which folder. Once one for a signal or an error is set, no stop in a file of a relative name counts.
 * Used by {@link BashBreakpoints}.
 *
 * @example
 * const reads = new BashSourceReads({ script: '/repo/check', scriptName: 'check', citedFiles: [] })
 * const number = reads.record({ fileReports: [], entered: './lib.sh', folder: '/repo', functions: '' }) // => 1
 * reads.fileOf('./lib.sh', { fileReports: [number], mayRunHandlers: false }) // => { path: '/repo/lib.sh', hash: '…' }
 */
export class BashSourceReads {
  /** By report number, from 1. */
  private readonly reports: FileReport[] = []
  private readonly script: ReadFile | undefined
  /** Files with a breakpoint, as they were before the shell first reported. */
  private readonly watched = new Map<string, ReadFile>()

  constructor(
    private readonly run: {
      /** The script's real path. */
      script: string
      /** The script as `$0` names it. */
      scriptName: string
      citedFiles: ReadonlyArray<{ realPath: string; text: string }>
    },
  ) {
    this.script = this.readFile(run.script)
  }

  /** Keeps a file as it is before the script reads it; called when it gets its first breakpoint. Once a read was reported, only reports say what was read. */
  watch(path: string): void {
    const text = this.reports.length > 0 ? undefined : readBashFile(path)
    if (text !== undefined)
      this.watched.set(path, { readPath: path, path, hash: sha256(text) })
  }

  /**
   * Keeps what Bash may just have read. The shell waits meanwhile, so the file is read here as Bash read it.
   * @param report - The shell's report.
   * @returns The report's number, which the shell and every subshell it starts from now on name at their stops.
   */
  record(report: BashFileReport): number {
    const { entered, folder, functions } = report
    const known = new Set([
      this.run.scriptName,
      ...this.reportsOf(report.fileReports).flatMap(({ seen }) =>
        seen.map(({ name }) => name),
      ),
    ])
    const names = entered === '' ? filesOfFunctions(functions) : [entered]
    const read = (name: string): ReadName => {
      const path = this.pathOf(name, folder)
      return {
        name,
        file: path === undefined ? undefined : this.readFile(path),
      }
    }
    this.reports.push({
      seen: names
        .filter((name) => entered !== '' || !known.has(name))
        .map((name) => read(name)),
      // A known name that leads to no file from here: nothing was read by it now.
      possible:
        entered === ''
          ? names
              .filter((name) => known.has(name))
              .map((name) => read(name))
              .filter(({ file }) => file !== undefined)
          : [],
    })
    return this.reports.length
  }

  /**
   * Says which file was read under the name of a frame's file. It reads no file.
   * @param name - The name Bash gives for the frame's file.
   * @param stop - What the shell reported; without file reports for the frame of the script itself, which no file read later can stand in for.
   * @returns The file and the hash of the text it was read with, or the doubt with every file it may be.
   */
  fileOf(
    name: string,
    stop: Pick<BashStopReport, 'fileReports' | 'mayRunHandlers'>,
  ): BashFrameFile {
    const reports = this.reportsOf(stop.fileReports)
    const reported = reports
      .flatMap(({ seen }) => seen)
      .filter((read) => read.name === name)
    const seen = [...this.seenWithoutReport(name, reported), ...reported]
    const files = seen.flatMap(({ file }) => file ?? [])
    const possible = reports
      .flatMap((report) => report.possible)
      .flatMap((read) => (read.name === name && read.file ? read.file : []))
    const paths = [...new Set([...files, ...possible].map(({ path }) => path))]
    const [first] = files
    // A read that left no file to compare with may be the one that counts.
    if (!first || files.length < seen.length)
      return { doubt: 'read-unseen', paths }
    // From another folder, a trap handler reads another file under a relative name.
    const mayBeOfHandler =
      stop.mayRunHandlers && !isAbsolute(name) && name !== this.run.scriptName
    const doubt =
      doubtBetween(first, files, possible) ??
      (mayBeOfHandler ? 'which-file' : undefined)
    return doubt ? { doubt, paths } : first
  }

  /** What needs no report: the script itself, and, for an absolute name nobody saw being read, the file as it was before the script ran. */
  private seenWithoutReport(
    name: string,
    reported: readonly ReadName[],
  ): ReadName[] {
    if (name === this.run.scriptName) return [{ name, file: this.script }]
    if (reported.length > 0 || !isAbsolute(name)) return []
    const path = this.pathOf(name, '')
    const file = path === undefined ? undefined : this.watched.get(path)
    return file ? [{ name, file }] : []
  }

  private reportsOf(numbers: readonly number[]): FileReport[] {
    return numbers.flatMap((number) => this.reports[number - 1] ?? [])
  }

  private pathOf(name: string, folder: string): string | undefined {
    // A name such as ../lib.sh starts from the folder itself, not from a link to it.
    const base = isAbsolute(folder) ? realPathOf(folder) : undefined
    if (!isAbsolute(name) && base === undefined) return undefined
    const path = realPathOf(resolve(base ?? '', name))
    return path === undefined || NO_REPOSITORY_FILE.test(path)
      ? undefined
      : path
  }

  /** Reads a file. A script may source a copy it made of a cited file, or of its beginning; the lines are the cited file's then. */
  private readFile(path: string): ReadFile | undefined {
    const text = readBashFile(path)
    if (text === undefined) return undefined
    const { citedFiles } = this.run
    const isCited = citedFiles.some(({ realPath }) => realPath === path)
    const original =
      isCited || text.length < BASH_SOURCED_COPY_MIN_CHARS
        ? undefined
        : citedFiles.find((cited) => cited.text.startsWith(text))
    return original
      ? {
          readPath: path,
          path: original.realPath,
          hash: sha256(original.text),
        }
      : { readPath: path, path, hash: sha256(text) }
  }
}
