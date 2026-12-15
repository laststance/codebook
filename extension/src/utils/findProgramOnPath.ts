import { posix, win32 } from 'node:path'

import {
  environmentVariable,
  type ProcessEnvironment,
} from './environmentVariable'
import { isProgramFile } from './isProgramFile'

/** What {@link findProgramOnPath} looks with; each is the real one unless a test names its own. */
export type ProgramLookupInputs = {
  /** The system whose rules apply: `process.platform` in the product. */
  platform?: NodeJS.Platform
  /** Where `PATH` (and on Windows `PATHEXT`) are read: `process.env` in the product. */
  environment?: ProcessEnvironment
  /** Says whether a path is a program file this user may start: {@link isProgramFile} in the product. */
  isProgramFile?: (path: string) => Promise<boolean>
}

/** The program extensions Windows tries when `PATHEXT` is not set. */
const DEFAULT_WINDOWS_PROGRAM_EXTENSIONS = '.COM;.EXE;.BAT;.CMD'

/** The extensions of a program Node.js starts without a shell on Windows; a batch file (`.bat`, `.cmd`) needs one and is never taken. */
const EXTENSIONS_STARTED_WITHOUT_SHELL = new Set(['.com', '.exe'])

/** A Windows folder named from a drive's root (`C:\…`) or on a network share (`\\server\share\…`); a folder rooted on the current drive (`\bin`) or a relative one is none. */
const WINDOWS_ABSOLUTE_FOLDER = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/

/**
 * Lists the folders of `PATH` that a search may look in: only absolute ones; called by {@link programCandidates}.
 * An empty entry means the current folder on macOS and Linux, and a relative entry is read from the current folder, which for Codebook's commands is often the learner's opened project; neither is ever looked in.
 * @param pathText - The value of `PATH`.
 * @param platform - The system whose separators and rules apply.
 * @returns The absolute folders, in `PATH`'s order, a Windows entry's quotes removed.
 * @example
 * searchedFolders('.:/usr/local/bin::/usr/bin', 'linux') // => ['/usr/local/bin', '/usr/bin']
 */
function searchedFolders(
  pathText: string,
  platform: NodeJS.Platform,
): string[] {
  if (platform !== 'win32')
    return pathText
      .split(':')
      .filter((entry) => entry !== '' && posix.isAbsolute(entry))
  return (
    pathText
      .split(';')
      // Windows allows a folder in quotes in PATH.
      .map((entry) => entry.replace(/^"(.*)"$/, '$1'))
      .filter((entry) => WINDOWS_ABSOLUTE_FOLDER.test(entry))
  )
}

/**
 * Names the files a folder of `PATH` may hold the program as; called by {@link programCandidates} for each searched folder.
 * @param folder - An absolute folder.
 * @param programName - The program's bare name, without an extension.
 * @param platform - The system whose rules apply.
 * @param programExtensions - On Windows, the value of `PATHEXT`.
 * @returns `<folder>/<name>` on macOS and Linux; on Windows `<folder>\<name><ext>` for each extension of `PATHEXT` in its order that Node.js starts without a shell.
 * @example
 * candidatesIn('C:\\Program Files\\Git\\cmd', 'git', 'win32', '.COM;.EXE;.BAT') // => ['C:\\Program Files\\Git\\cmd\\git.com', 'C:\\Program Files\\Git\\cmd\\git.exe']
 */
function candidatesIn(
  folder: string,
  programName: string,
  platform: NodeJS.Platform,
  programExtensions: string,
): string[] {
  if (platform !== 'win32') return [posix.join(folder, programName)]
  return programExtensions
    .split(';')
    .map((extension) => extension.toLowerCase())
    .filter((extension) => EXTENSIONS_STARTED_WITHOUT_SHELL.has(extension))
    .map((extension) => win32.join(folder, `${programName}${extension}`))
}

/**
 * Lists every path the program may lie at, in `PATH`'s order, from the absolute folders of `PATH` alone; called by {@link findProgramOnPath}.
 * @param programName - The program's bare name.
 * @param platform - The system whose rules apply.
 * @param environment - Where `PATH` and, on Windows, `PATHEXT` are read.
 * @returns The candidates of each searched folder ({@link searchedFolders}, {@link candidatesIn}); empty when `PATH` holds no absolute folder.
 * @example
 * programCandidates('git', 'linux', { PATH: '.:/usr/local/bin:/usr/bin' }) // => ['/usr/local/bin/git', '/usr/bin/git']
 */
function programCandidates(
  programName: string,
  platform: NodeJS.Platform,
  environment: ProcessEnvironment,
): string[] {
  const pathText = environmentVariable(environment, 'PATH', platform) ?? ''
  const programExtensions =
    environmentVariable(environment, 'PATHEXT', platform) ??
    DEFAULT_WINDOWS_PROGRAM_EXTENSIONS
  return searchedFolders(pathText, platform).flatMap((folder) =>
    candidatesIn(folder, programName, platform, programExtensions),
  )
}

/**
 * Finds a program by an absolute path from a search of `PATH` alone, never in the learner's project nor in the process's current folder, so a repository that carries a program of that name, or a relative `PATH` entry, can never decide which file starts.
 * Why: a bare name is looked up in the spawn's current folder before `PATH` on Windows (libuv's `search_path`), and a relative `PATH` entry is read from the spawn's current folder on every system, so one bare name can start different files in different folders. Only absolute `PATH` folders are searched; on Windows each `PATHEXT` extension that Node.js starts without a shell is tried in its order.
 * Called by {@link gitExecutablePath} for Git and by {@link probeRustToolchain} for `cargo`, `rustc` and `lldb-dap`, whose version it then probes at that path.
 * @param programName - The program's bare name, without an extension.
 * @param inputs - The platform, the environment and the program check of {@link ProgramLookupInputs}; the real ones when left out.
 * @returns The absolute path of the first program file in `PATH`'s order, or `undefined` when no searched folder holds one.
 * @example
 * await findProgramOnPath('git') // => '/usr/bin/git'
 * await findProgramOnPath('cargo', { platform: 'linux', environment: { PATH: 'bin:/opt/rust/bin' } }) // => '/opt/rust/bin/cargo'
 */
export async function findProgramOnPath(
  programName: string,
  inputs: ProgramLookupInputs = {},
): Promise<string | undefined> {
  const isProgram = inputs.isProgramFile ?? isProgramFile
  const candidates = programCandidates(
    programName,
    inputs.platform ?? process.platform,
    inputs.environment ?? process.env,
  )
  // One candidate at a time, in PATH's order: the first program file is the program.
  for (const candidate of candidates)
    if (await isProgram(candidate)) return candidate
  return undefined
}
