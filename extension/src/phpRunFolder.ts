import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import {
  PHP_RUN_FOLDER_PREFIX,
  PHP_RUN_OWNER_LIMIT_BYTES,
  XDEBUG_CONNECT_TIMEOUT_MS,
} from './constants'
import type { PhpDebugTarget } from './phpDebugTypes'
import { PHP_RUN_OWNER_FILE } from './phpRunOwnerSchema'
import { atomicPrivateWrite } from './utils/atomicPrivateWrite'
import type { PhpInstallation } from './utils/readPhpInstallation'
import { readProcessStart } from './utils/readProcessStart'

/** Only this user reads the settings of a run. */
const PRIVATE_FILE_MODE = 0o600

/** A process with its start, which is absent when the system does not tell it. */
type NotedProcess = { processId: number; startedAt: string | undefined }

/** Names a process of the run, as a later run compares it. */
async function noted(processId: number): Promise<NotedProcess> {
  return { processId, startedAt: await readProcessStart(processId) }
}

/** The settings that make each PHP of a run load Xdebug and connect to Codebook. They stand in the last folder PHP reads, so they win over the learner's. */
function settingsFor(port: number, xdebug: PhpInstallation['xdebug']): string {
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
    '',
  ].join('\n')
}

/**
 * The private folder of one `php-test` run, outside of the project: PHP's settings for the run, PHPUnit's cache, and whose the folder is.
 *
 * Why it exists: Codebook changes neither a `php.ini` nor a file of the project, and an editor that is killed leaves the folder with the test behind; {@link removeLeftPhpRuns} takes both away by what stands in it.
 * Made by {@link OwnedPhpTestRun} right before the start, and removed once the test and all it started are gone.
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
  private isRemoved = false

  private constructor(
    readonly path: string,
    private readonly installation: PhpInstallation,
    private readonly host: NotedProcess,
  ) {
    this.cacheFolder = join(path, 'phpunit')
  }

  static async create(installation: PhpInstallation): Promise<PhpRunFolder> {
    const host = await noted(process.pid)
    const path = await mkdtemp(
      join(await realpath(tmpdir()), `${PHP_RUN_FOLDER_PREFIX}${process.pid}-`),
    )
    const folder = new PhpRunFolder(path, installation, host)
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
    await this.write(() =>
      writeFile(
        join(this.path, 'codebook.ini'),
        settingsFor(port, this.installation.xdebug),
        { mode: PRIVATE_FILE_MODE },
      ),
    )
    const { scanPath } = this.installation
    return scanPath === '' ? this.path : [scanPath, this.path].join(delimiter)
  }

  /** Writes down which process the test is, for the run that finds this folder after the editor was killed. */
  noteStarted(processId: number): Promise<void> {
    return this.write(async () => this.writeOwner(await noted(processId)))
  }

  /** Takes the folder away; one that cannot be removed is no failure of the run, and the next run takes it. */
  async remove(): Promise<void> {
    this.isRemoved = true
    await this.lastWrite
    await rm(this.path, { recursive: true, force: true }).catch(() => undefined)
  }

  /** Writes one file after the other, and none once the folder goes: a run can be stopped while its settings are written, and a file that came late would keep the folder. @throws Once the folder goes, so no PHP starts without the settings. */
  private write(work: () => Promise<void>): Promise<void> {
    const write = this.lastWrite.then(() => {
      if (this.isRemoved) throw new Error("The run's folder was removed.")
      return work()
    })
    this.lastWrite = write.catch(() => undefined)
    return write
  }

  /** Writes the owner; a start that cannot be read is left out, and nobody touches the folder then. */
  private writeOwner(test?: NotedProcess): Promise<void> {
    return atomicPrivateWrite(
      join(this.path, PHP_RUN_OWNER_FILE),
      { host: this.host, ...(test ? { test } : {}) },
      PHP_RUN_OWNER_LIMIT_BYTES,
    )
  }
}
