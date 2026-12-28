import { readFileSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { join } from 'node:path'

import {
  LARAVEL_FONTS_FILE,
  LARAVEL_FONTS_FILE_LIMIT_BYTES,
  LARAVEL_HOT_FILE,
  LARAVEL_HOT_FILE_LIMIT_BYTES,
  VITE_LOOPBACK_HOST,
} from './constants'
import { HotFileWriteGuard } from './hotFileWriteGuard'
import {
  type LaravelDevFileTimes,
  laravelDevFileTimes,
} from './utils/laravelDevFileTimes'
import { namesDevServer } from './utils/namesDevServer'

/** The files that laravel-vite-plugin writes while Vite listens and deletes at the end, with the most each can hold. */
const SHARED_FILES: ReadonlyMap<string, number> = new Map([
  [LARAVEL_HOT_FILE, LARAVEL_HOT_FILE_LIMIT_BYTES],
  [LARAVEL_FONTS_FILE, LARAVEL_FONTS_FILE_LIMIT_BYTES],
])

/** What {@link ForeignDevFiles} needs of Vite's server. */
type FollowedServer = {
  httpServer: Pick<Server, 'address' | 'once' | 'prependOnceListener'> | null
  restart?: () => Promise<void>
}

/** Vite's output says this in place of a restart. */
const KEPT_SETTINGS =
  "Codebook: the project's Vite config or an .env file changed. This run's Vite keeps the settings it started with; the next run reads them anew.\n"

/** One file that every dev server of the project writes under the same name. Kept by {@link ForeignDevFiles}. */
class SharedFile {
  /** What another dev server wrote; it stands there again at the end. */
  private foreign?: string
  private hasLooked = false

  constructor(
    readonly name: string,
    private readonly path: string,
    private readonly limit: number,
  ) {}

  /** The plugin writes over the text of a server that started meanwhile in the next moment. */
  noteOverwritten(): void {
    this.foreign = this.read()
  }

  /** Looks for the file of another dev server before the plugin deletes it. @param ownAddress - Where this process's Vite listens. */
  look(ownAddress: string): void {
    const text = this.read()
    // Deleted before the run's Vite closed, so the other server has ended and wants nothing back.
    if (text === undefined && !this.hasLooked) this.foreign = undefined
    else if (text !== undefined && !namesDevServer(text, ownAddress))
      this.foreign = text
    this.hasLooked = true
  }

  /** Writes the other server's text where the plugin deleted it. */
  giveBack(): void {
    if (this.foreign === undefined) return
    try {
      // Never over a file: what stands there is newer, or was left alone.
      writeFileSync(this.path, this.foreign, { flag: 'wx' })
    } catch {
      // It stands there, or its folder is gone.
    }
  }

  /** Reads the file as it is; nothing without one, and for one that holds more than it can. */
  private read(): string | undefined {
    try {
      const text = readFileSync(this.path, 'utf8')
      return text.length > this.limit ? undefined : text
    } catch {
      return undefined
    }
  }
}

/**
 * Keeps the files of another dev server of the project, `public/hot` and the fonts manifest, through the end of this process.
 *
 * Why it exists: laravel-vite-plugin overwrites both when Vite listens and deletes them when the server closes or the process ends, whoever wrote them. The learner can start their own server while the run's Vite reads its config, still stands or is being refused, and their application would then look for its modules in built files and lose its fonts.
 * Whose a file is that stands there when Vite listens is told by its time: the extension asked `public/hot` a moment before, and what was written since then is a running server's ({@link laravelDevFileTimes}). A project can keep the files elsewhere without saying so in its config; then the plugin writes and deletes nothing, and the run ends ({@link HotFileWriteGuard}).
 * Vite restarts by itself when its config or an `.env` file changes: a new server, whose plugin writes over the files once more, perhaps for another port. This one keeps its first settings instead, by which the run judged and sealed it.
 * The plugin deletes by `exit` listeners, which it registers while the server is created. They are taken away again and come back only once Vite listens: before that nothing was written, so there is nothing to delete, wherever the project's config puts its files. The process ends in many ways: a signal, a refusal, an error, a lost editor. Each of them comes by its `exit` event, so the files are read there right before the plugin's listeners and written again right after them.
 * Made by the Vite launcher (`viteLauncher.ts`) for the page of a Laravel application, before the project's config runs. A Vite that is killed runs no listener; {@link HotFileKeeper} looks after it.
 *
 * @example
 * const devFiles = new ForeignDevFiles('/repo')
 * const server = await vite.createServer(config) // the plugin registers its listeners
 * devFiles.holdListeners()
 * devFiles.follow(server)
 * devFiles.noteLeft({ 'public/hot': 1798400000000.5 }) // right before server.listen()
 * devFiles.beforeEnd() // right before server.close()
 */
export class ForeignDevFiles {
  private readonly files: readonly SharedFile[]
  /** The listeners of this process before the project's config ran. */
  private readonly own: ReadonlySet<NodeJS.ExitListener>
  private readonly held: NodeJS.ExitListener[] = []
  /** What nobody wanted any more at the extension's last look. */
  private left: LaravelDevFileTimes = {}
  /** Where this process's Vite listens; nothing before it does. */
  private address?: string

  /** @param packageRoot - The application's folder. */
  constructor(private readonly packageRoot: string) {
    this.files = [...SHARED_FILES].map(
      ([name, limit]) => new SharedFile(name, join(packageRoot, name), limit),
    )
    process.on('exit', this.look)
    this.own = new Set(process.listeners('exit'))
  }

  /** Takes the `exit` listeners away that the project's config registered, until Vite listens. What they would end is in this process's group, which Codebook ends. */
  holdListeners(): void {
    if (this.address !== undefined) return
    for (const listener of process.listeners('exit'))
      if (!this.own.has(listener)) {
        process.removeListener('exit', listener)
        this.held.push(listener)
      }
  }

  /** Comes before and after the plugin's own listener for the event in which it writes, and gives it its `exit` listeners back. */
  follow(server: FollowedServer): void {
    server.restart = async () => void process.stdout.write(KEPT_SETTINGS)
    const { httpServer } = server
    if (!httpServer) return
    let address = ''
    let guard: HotFileWriteGuard | undefined
    httpServer.prependOnceListener('listening', () => {
      const bound = httpServer.address()
      const port = typeof bound === 'object' ? bound?.port : undefined
      address = `http://${VITE_LOOPBACK_HOST}:${port}`
      this.noteOverwritten()
      guard = new HotFileWriteGuard(join(this.packageRoot, LARAVEL_HOT_FILE))
      guard.begin()
    })
    httpServer.once('listening', () => {
      guard?.end()
      this.address = address
      for (const listener of this.held) process.on('exit', listener)
      process.on('exit', this.giveBack)
    })
  }

  /** The extension asked `public/hot` for the last time, and nothing answered. @param times - When the files were written that stood there by then. */
  noteLeft(times: LaravelDevFileTimes = {}): void {
    this.left = times
  }

  /** Vite closes now, or the process ends: the plugin deletes the fonts manifest at the first, `public/hot` at the second. */
  beforeEnd(): void {
    this.holdListeners()
    this.look()
  }

  private noteOverwritten(): void {
    const times = laravelDevFileTimes(this.packageRoot)
    for (const file of this.files)
      if (times[file.name] !== this.left[file.name]) file.noteOverwritten()
  }

  private readonly look = (): void => {
    if (this.address === undefined) return
    for (const file of this.files) file.look(this.address)
  }

  private readonly giveBack = (): void => {
    for (const file of this.files) file.giveBack()
  }
}
