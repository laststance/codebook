import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import {
  PHP_RUN_FOLDER_PREFIX,
  PHP_RUN_OWNER_LIMIT_BYTES,
  STARTED_PROGRAM_START_QUERY_TIMEOUT_MS,
  XDEBUG_CONNECT_TIMEOUT_MS,
} from './constants'
import type { PhpDebugTarget } from './phpDebugTypes'
import { PHP_RUN_OWNER_FILE } from './phpRunOwnerSchema'
import { atomicPrivateWrite } from './utils/atomicPrivateWrite'
import type { PhpInstallation } from './utils/readPhpInstallation'
import {
  readProcessStart,
  type ProcessStartReader,
} from './utils/readProcessStart'

/** Only this user reads the settings of a run. */
const PRIVATE_FILE_MODE = 0o600

/** A process with its start, which is absent when the system does not tell it. */
export type NotedProcess = { processId: number; startedAt: string | undefined }

/** What a run's folder is for. */
type PhpRunFolderOptions = {
  /** Lines of PHP's settings beside those of the debugger; none for a test. */
  settings?: readonly string[]
  /** Reads when the program was started; {@link readProcessStart} unless a test names its own. */
  readStart?: ProcessStartReader
  /** Where a web server will listen; the folder names it before the server starts, so that one whose process could not be noted any more is still known. */
  port?: number
}

/** The settings that make each PHP of a run load Xdebug and connect to Codebook, and those of the run. They stand in the last folder PHP reads, so they win over the learner's. */
function settingsFor(
  port: number,
  xdebug: PhpInstallation['xdebug'],
  settings: readonly string[],
): string {
  return [
    // A second one would be a warning in the test's output.
    ...(xdebug.isLoaded ? [] : [`zend_extension="${xdebug.file}"`]),
    'xdebug.mode=debug',
    'xdebug.start_with_request=yes',
    'xdebug.client_host=127.0.0.1',
    `xdebug.client_port=${port}`,
    `xdebug.connect_timeout_ms=${XDEBUG_CONNECT_TIMEOUT_MS}`,
    'xdebug.discover_client_host=0',
    'xdebug.log=',
    'xdebug.log_level=0',
    'xdebug.idekey=',
    'xdebug.cloud_id=',
    'xdebug.use_compression=0',
    'xdebug.control_socket=off',
    // PHP says on each start that its JIT and Xdebug exclude each other; without a JIT it says nothing.
    'opcache.jit=disable',
    'opcache.jit_buffer_size=0',
    // A preloaded file runs before the test, with a connection of its own that ends before PHPUnit begins.
    'opcache.preload=',
    ...settings,
    '',
  ].join('\n')
}

/**
 * The private folder of one PHP program of a run, a test or the web server of a page, outside of the project: PHP's settings for the run, PHPUnit's cache, and whose the folder is.
 *
 * Why it exists: Codebook changes neither a `php.ini` nor a file of the project, and an editor that is killed leaves the folder with the program behind; {@link removeLeftPhpRuns} takes both away by what stands in it.
 * Made by {@link OwnedPhpTestRun} and by {@link LaravelServerBase} right before the start, and removed once the program and all it started are gone.
 *
 * @example
 * const folder = await PhpRunFolder.create(installation)
 * await folder.writeSettings(52011) // => '/opt/homebrew/etc/php/8.5/conf.d:/private/tmp/codebook-php-4711-x1Yz9a'
 * await folder.remove()
 */
export class PhpRunFolder {
  /** Where PHPUnit keeps what it would else write into the project. */
  readonly cacheFolder: string
  private lastWrite: Promise<void> = Promise.resolve()
  /** Aborted once the folder goes. */
  private readonly removal = new AbortController()

  private constructor(
    readonly path: string,
    private readonly installation: PhpInstallation | undefined,
    private readonly host: NotedProcess,
    private readonly options: PhpRunFolderOptions,
  ) {
    this.cacheFolder = join(path, 'phpunit')
  }

  /**
   * Makes the folder, which says whose it is before anything else stands in it.
   * @param installation - The PHP whose settings are written; absent for a program without a debugger, which runs with the learner's own.
   * @param options - What the folder is for ({@link PhpRunFolderOptions}).
   */
  static async create(
    installation: PhpInstallation | undefined,
    options: PhpRunFolderOptions = {},
  ): Promise<PhpRunFolder> {
    const { pid } = process
    // Every storage lock shares this one read of the window's own start, so it keeps their short bound.
    const host = { processId: pid, startedAt: await readProcessStart(pid) }
    const path = await mkdtemp(
      join(await realpath(tmpdir()), `${PHP_RUN_FOLDER_PREFIX}${pid}-`),
    )
    const folder = new PhpRunFolder(path, installation, host, options)
    try {
      await folder.writeOwner()
      await mkdir(folder.cacheFolder)
    } catch (error) {
      await folder.remove()
      throw error
    }
    return folder
  }

  /**
   * Writes the settings for the debugger's port.
   * @returns The value of `PHP_INI_SCAN_DIR`: the folders PHP reads for the learner, then this one. An empty part would name PHP's built-in folder, which is not the learner's under Laravel Herd.
   */
  readonly writeSettings: PhpDebugTarget['writeSettings'] = async (port) => {
    const {
      installation,
      options: { settings = [] },
    } = this
    if (!installation)
      throw new Error('This PHP runs with the settings of the learner.')
    const { scanPath, xdebug } = installation
    await this.write(() =>
      writeFile(
        join(this.path, 'codebook.ini'),
        settingsFor(port, xdebug, settings),
        { mode: PRIVATE_FILE_MODE },
      ),
    )
    return scanPath === '' ? this.path : [scanPath, this.path].join(delimiter)
  }

  /**
   * Writes down which process the program is, for the run that finds this folder after the editor was killed.
   *
   * Without its start nobody may end that program later, so on a busy machine the system gets longer for the answer than elsewhere ({@link STARTED_PROGRAM_START_QUERY_TIMEOUT_MS}); the folder's removal ends the wait.
   * @param processId - The program.
   * @param signal - Ends the wait when the run is stopped.
   * @returns The process with its start, once the note stands.
   * @throws The signal's reason when it ended the wait.
   */
  noteStarted(processId: number, signal?: AbortSignal): Promise<NotedProcess> {
    const {
      options: { readStart = readProcessStart },
      removal,
    } = this
    return this.write(async () => {
      const startedAt = await readStart(processId, {
        queryTimeoutMs: STARTED_PROGRAM_START_QUERY_TIMEOUT_MS,
        signal: signal
          ? AbortSignal.any([signal, removal.signal])
          : removal.signal,
      })
      // A start that was read is written down in any case; one the stop cut off is no answer of the system.
      if (startedAt === undefined) signal?.throwIfAborted()
      const program = { processId, startedAt }
      await this.writeOwner(program)
      return program
    })
  }

  /** Takes the folder away; one that cannot be removed is no failure of the run, and the next run takes it. */
  async remove(): Promise<void> {
    this.removal.abort()
    await this.lastWrite
    await rm(this.path, { recursive: true, force: true }).catch(() => undefined)
  }

  /** Writes one file after the other, and none once the folder goes: a run can be stopped while its settings are written, and a file that came late would keep the folder. @throws Once the folder goes, so no PHP starts without the settings. */
  private write<Written>(work: () => Promise<Written>): Promise<Written> {
    const write = this.lastWrite.then(() => {
      if (this.removal.signal.aborted)
        throw new Error("The run's folder was removed.")
      return work()
    })
    this.lastWrite = write.then(
      () => undefined,
      () => undefined,
    )
    return write
  }

  /** Writes the owner; a start that cannot be read is left out, and nobody ends that program later. */
  private writeOwner(test?: NotedProcess): Promise<void> {
    return atomicPrivateWrite(
      join(this.path, PHP_RUN_OWNER_FILE),
      {
        host: this.host,
        ...(test ? { test } : {}),
        // Absent for a test: JSON has no key for `undefined`.
        port: this.options.port,
      },
      PHP_RUN_OWNER_LIMIT_BYTES,
    )
  }
}
