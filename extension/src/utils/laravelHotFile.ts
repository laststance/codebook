import { constants } from 'node:fs'
import { lstat, open, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import {
  LARAVEL_FONTS_FILE,
  LARAVEL_HOT_FILE,
  LARAVEL_HOT_FILE_ANSWER_MS,
  LARAVEL_HOT_FILE_LIMIT_BYTES,
} from '../constants'
import type { StudyError } from '../errors'
import type { HotFileState } from '../laravelRunTypes'

import { acceptsConnection } from './acceptsConnection'
import { isFile } from './isFile'
import {
  type LaravelDevFileTimes,
  laravelDevFileTimes,
} from './laravelDevFileTimes'
import { laravelRefusal } from './laravelRefusal'
import { laravelServerFailure } from './laravelServerFailure'
import { namesDevServer } from './namesDevServer'
import { systemErrorCode } from './systemErrorCode'

/** What stands in the file before a run whose Vite may start. */
type IdleHotFile = Exclude<HotFileState, { kind: 'in-use' }>

/** Starting Vite opens the file for writing and removes it at the end, wherever its name leads. */
function oddHotFile(): StudyError {
  return laravelRefusal(
    'web-root',
    `\`${LARAVEL_HOT_FILE}\` of this project is a link or no ordinary file, so starting Vite could overwrite something else. Remove it, then start again.`,
    { path: LARAVEL_HOT_FILE },
  )
}

/** Laravel follows such a file to an address that Codebook does not read. */
function unreadHotFile(): StudyError {
  return laravelRefusal(
    'web-root',
    `\`${LARAVEL_HOT_FILE}\` of this project is a link or no ordinary file, and Laravel takes the scripts of the page from the address in it. Codebook does not read such a file, so it cannot tell where they would come from. Remove it, then start again.`,
    { path: LARAVEL_HOT_FILE },
  )
}

/** The learner's web root itself is a link: Vite would write through it, and unlike a hot file it is nothing to remove. */
function oddWebRoot(): StudyError {
  const folder = dirname(LARAVEL_HOT_FILE)
  return laravelRefusal(
    'web-root',
    `The folder \`${folder}\` of this project is a link or no folder, and Vite writes \`${LARAVEL_HOT_FILE}\` into it. Codebook starts Vite only for a project whose \`${folder}\` is a folder of its own. Leave it as it is: this page cannot be run yet.`,
    { path: folder },
  )
}

/**
 * Reads the text of `public/hot`, through no link.
 * @param packageRoot - The application's real folder.
 * @returns The text without blanks around it; `undefined` when there is no such file.
 * @throws `LARAVEL_REFUSED` (`web-root`) for a link, a folder, a file with a second name, and one that holds more than an address; also when `public` itself is a link.
 */
async function readHotText(packageRoot: string): Promise<string | undefined> {
  const path = join(packageRoot, LARAVEL_HOT_FILE)
  const folder = await lstat(dirname(path)).catch(() => undefined)
  if (!folder?.isDirectory()) throw oddWebRoot()
  return textOfHotFile(path, oddHotFile)
}

/** Reads the text of the file at `path` for {@link readHotText} and {@link lookAtHotFile}, or throws what the caller says of one that is odd. */
async function textOfHotFile(
  path: string,
  refusalOfOdd: () => StudyError,
): Promise<string | undefined> {
  let isAbsent = false
  // Not blocked by a pipe of that name, and led nowhere by a link.
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    isAbsent = systemErrorCode(error) === 'ENOENT'
    return undefined
  })
  if (!handle) {
    if (isAbsent) return undefined
    throw refusalOfOdd()
  }
  try {
    const entry = await handle.stat()
    if (
      !entry.isFile() ||
      entry.nlink > 1 ||
      entry.size > LARAVEL_HOT_FILE_LIMIT_BYTES
    )
      throw refusalOfOdd()
    return (await handle.readFile('utf8')).trim()
  } finally {
    await handle.close()
  }
}

/** Reads an address as the file holds it; nothing for a text that is none. */
function addressIn(text: string): URL | undefined {
  try {
    const address = new URL(text)
    return address.hostname ? address : undefined
  } catch {
    return undefined
  }
}

/** Asks an address once whether something accepts connections there. */
async function answers(address: URL): Promise<boolean> {
  const { protocol, hostname, port } = address
  return acceptsConnection(
    // An address of IPv6 stands in brackets.
    hostname.replace(/^\[|\]$/g, ''),
    Number(port) || (protocol === 'https:' ? 443 : 80),
    LARAVEL_HOT_FILE_ANSWER_MS,
    new AbortController().signal,
  )
}

/** Asks the address that the file holds, once. Called for every look at the file. */
async function stateOf(text: string | undefined): Promise<HotFileState> {
  if (text === undefined) return { kind: 'absent' }
  const address = addressIn(text)
  return address && (await answers(address))
    ? { kind: 'in-use', address: address.origin }
    : { kind: 'left', text }
}

/**
 * Reads `public/hot`, the file by which Laravel finds the Vite dev server, and asks its address once.
 *
 * Why it exists: laravel-vite-plugin removes the file when its process ends, whoever wrote it, so any second Vite of the project takes it away from the one that runs. The run has to know before it starts one.
 * Called by {@link requireIdleHotFile}.
 *
 * @param packageRoot - The application's real folder.
 * @returns
 * - `absent`: no such file
 * - `left`: nothing accepts at its address within a second, or it holds no address
 * - `in-use`: the address, at which something accepts
 * @throws `LARAVEL_REFUSED` (`web-root`) when Vite would write through a link, or into something that is no ordinary file.
 * @example await readHotFile('/repo') // => { kind: 'in-use', address: 'http://127.0.0.1:5173' }
 */
export async function readHotFile(packageRoot: string): Promise<HotFileState> {
  return stateOf(await readHotText(packageRoot))
}

/**
 * Reads `public/hot` for a run that starts no Vite, and only looks where Laravel will look.
 *
 * Why it is not {@link readHotFile}: nothing is written into the web root then, so a link there is as good as a folder, and what Laravel takes for no hot file is none for this run.
 * Called by {@link chooseLaravelScripts}.
 * @param packageRoot - The application's real folder.
 * @returns As {@link readHotFile}; `absent` also for a folder of that name and for a link that leads nowhere, in which Laravel finds no address either.
 * @throws `LARAVEL_REFUSED` (`web-root`) for a file that Laravel would read and Codebook does not: a link, a file with a second name, and one that holds more than an address. As `absent` it would let a dev server serve the page while the learner reads that the built scripts run.
 * @example await lookAtHotFile('/repo') // => { kind: 'left', text: 'http://127.0.0.1:5173' }
 */
export async function lookAtHotFile(
  packageRoot: string,
): Promise<HotFileState> {
  const path = join(packageRoot, LARAVEL_HOT_FILE)
  // Laravel asks the same, `is_file`, before it reads the address.
  if (!(await isFile(path))) return { kind: 'absent' }
  return stateOf(await textOfHotFile(path, unreadHotFile))
}

/**
 * Reads `public/hot` and refuses a run while its address answers.
 * Called by {@link planLaravelRun}, and by the adapter once more right before it starts Vite: the learner can have started theirs while they were asked. The last look is {@link requireStillIdleHotFile}.
 * @param packageRoot - The application's real folder.
 * @returns What the file held; the end of the run leaves none.
 * @throws `LARAVEL_REFUSED` with `dev-server-running`, or with `web-root` as {@link readHotFile}.
 * @example await requireIdleHotFile('/repo') // => { kind: 'absent' }
 */
export async function requireIdleHotFile(
  packageRoot: string,
): Promise<IdleHotFile> {
  const state = await readHotFile(packageRoot)
  if (state.kind !== 'in-use') return state
  throw laravelRefusal(
    'dev-server-running',
    `A Vite dev server is running for this project at ${state.address} (\`${LARAVEL_HOT_FILE}\`), started by you or by a Codebook run of another window. A second one would take that file away from it. Stop it (Ctrl+C where \`composer dev\` or \`npm run dev\` runs), then start again.`,
    { address: state.address },
  )
}

/** What of the project ran by the time of the last look. */
const CONFIG_RAN =
  "The project's Vite config ran for it; PHP and the page did not start."

/**
 * Reads `public/hot` for the last time, right before Vite listens.
 *
 * Why it exists: reading the project's config takes seconds, in which the learner can start their own dev server. Unlike in {@link requireIdleHotFile} the config and its plugins have run by now, so this is a failure of the start and no refusal of an untouched project.
 * Called by the adapter of a Laravel page.
 * @param packageRoot - The application's real folder.
 * @returns When the files were written that are nobody's; the launcher keeps one that has another time by the moment it is written over.
 * @throws `LARAVEL_SERVER_FAILED` with `dev-server-running`, or with `hot-file` when Vite would write through a link by now.
 * @example await requireStillIdleHotFile('/repo') // => {}
 */
export async function requireStillIdleHotFile(
  packageRoot: string,
): Promise<LaravelDevFileTimes> {
  // Read before the address is asked: a server that writes meanwhile leaves another time.
  const times = laravelDevFileTimes(packageRoot)
  const state = await readHotFile(packageRoot).catch(() => undefined)
  if (!state)
    throw laravelServerFailure(
      'hot-file',
      `\`${LARAVEL_HOT_FILE}\` of this project is a link or no ordinary file by now, so Vite would write over something else. ${CONFIG_RAN}`,
    )
  if (state.kind !== 'in-use') return times
  throw laravelServerFailure(
    'dev-server-running',
    `A Vite dev server started for this project at ${state.address} (\`${LARAVEL_HOT_FILE}\`) while Codebook read its Vite config, and a second one would take that file away from it. ${CONFIG_RAN} Stop that server (Ctrl+C where \`composer dev\` or \`npm run dev\` runs), then start again.`,
  )
}

/**
 * Holds the address of a run's Vite in `public/hot`: the page finds its modules by it, and none is left once Vite is gone.
 *
 * Why it exists: the plugin inside the run's Vite writes the file and removes it at the end, but a Vite that has to be killed leaves it behind, and the application would then look for a server that is gone. What another dev server wrote meanwhile is the launcher's to keep ({@link ForeignDevFiles}).
 * Made by the adapter of a Laravel page right before Vite starts; the end of Vite calls the rest.
 *
 * @example
 * const hotFile = new HotFileKeeper('/repo')
 * await hotFile.takeOwn('http://127.0.0.1:5173')
 * await hotFile.settle() // once Vite is gone
 */
export class HotFileKeeper {
  private own?: string

  /** @param packageRoot - The application's real folder. */
  constructor(private readonly packageRoot: string) {}

  /**
   * Vite listens, so the file has to name its address.
   * @param address - `http://127.0.0.1:5173`.
   * @throws `LARAVEL_SERVER_FAILED` (`hot-file`) when it does not: Laravel would look for the page's modules elsewhere.
   */
  async takeOwn(address: string): Promise<void> {
    this.own = address
    if ((await this.read()) === address) return
    throw laravelServerFailure(
      'hot-file',
      `Vite started, but \`${LARAVEL_HOT_FILE}\` does not name its address, so Laravel would not find the page's modules. The project's \`vite.config\` has to use laravel-vite-plugin with its default hot file.`,
    )
  }

  /** After Vite is gone: removes this run's own address, and the fonts that name it. Another one is that of a server somebody started meanwhile. */
  async settle(): Promise<void> {
    if (this.own === undefined) return
    if ((await this.read()) === this.own)
      await rm(join(this.packageRoot, LARAVEL_HOT_FILE), { force: true })
    const fonts = join(this.packageRoot, LARAVEL_FONTS_FILE)
    if (namesDevServer(await readFile(fonts, 'utf8').catch(() => ''), this.own))
      await rm(fonts, { force: true })
  }

  /** Reads the file; one that nobody can vouch for says nothing, and nobody touches it. */
  private read(): Promise<string | undefined> {
    return readHotText(this.packageRoot).catch(() => undefined)
  }
}
