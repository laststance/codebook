import {
  VITE_FOREIGN_SERVER_RUNTIMES,
  VITE_SERVER_STOP_MINIMUM_MAJOR,
} from './constants'
import { StudyError } from './errors'
import type { ViteServerRuntimeFacts } from './utils/describeViteServerRuntime'
import { viteHelpAnchor } from './viteRefusals'

/** The recovery of a server stop in code that does not run in the Vite process; it names no value, because a recovery override reaches MCP unsanitized. */
const SERVER_CODE_OUTSIDE_RECOVERY = `Tell the learner this app's server code does not run in the Vite dev server's own process, so Codebook cannot pause it (details.runtimes names the tool, details.environments the Vite environments); never edit the project to change that. Explain the server code from its source and say it was not observed, or pause the page's side of the same click with browser stops. Recovery: fix the configuration, then one new start. No server listened, no browser opened and no input was sent. See ${viteHelpAnchor('VITE_UNSUPPORTED')}.`

/** The recovery of a server stop in an app whose Vite is older than {@link VITE_SERVER_STOP_MINIMUM_MAJOR}; it names no value, as {@link SERVER_CODE_OUTSIDE_RECOVERY}. */
const SERVER_STOP_VITE_MAJOR_RECOVERY = `Tell the learner that Codebook pauses server code of a Vite dev server from Vite ${VITE_SERVER_STOP_MINIMUM_MAJOR} on; never change the app's Vite yourself. Pause the page's side of the same click with browser stops, which work with this Vite, and explain the server code from its source as not observed. Recovery: fix the configuration, then one new start. No server listened, no browser opened and no input was sent. See ${viteHelpAnchor('VITE_UNSUPPORTED')}.`

/** The recovery of a server stop in a file whose path holds a space; it names no value, as {@link SERVER_CODE_OUTSIDE_RECOVERY}. */
const SPACE_IN_PATH_RECOVERY = `Tell the learner that the folder of this repository, or a folder in it, has a space in its name, and that the debugger then takes another line for the declared one in server code that Vite runs; never rename or move a folder yourself. Pause the page's side of the same click with browser stops, which work there, and explain the server code from its source as not observed; or the learner opens a copy of the repository in a folder without a space. Recovery: fix the configuration, then one new start. No server was started, no browser opened and no input was sent. See ${viteHelpAnchor('VITE_UNSUPPORTED')}.`

/**
 * Refuses a server stop of a `vite-dev` run in a file whose path holds a space.
 *
 * Why it exists: Vite writes a server module's address with `%20` for a space, because a space would end it, and VS Code's JavaScript debugger does not read it back: it looks for the source in a folder that does not exist and pauses on another line than the declared one, or never (measured on Vite 6, 7 and 8). The click would be sent for nothing. Called by {@link ConfiguredBrowserRun} for each server stop before any process starts; page stops are not concerned.
 * @param realPath - The stop file's real path, which Vite names the module by.
 * @param file - The repository-relative stop file.
 * @returns The `VITE_UNSUPPORTED` refusal (`details.reason` `server-stop-path-with-space`); `undefined` for a path without white space.
 * @example
 * viteServerPathRefusal('/work/shop/src/db.ts', 'src/db.ts') // => undefined
 * viteServerPathRefusal('/work/My Shop/src/db.ts', 'src/db.ts')?.details?.reason // => 'server-stop-path-with-space'
 */
export function viteServerPathRefusal(
  realPath: string,
  file: string,
): StudyError | undefined {
  if (!/\s/.test(realPath)) return undefined
  const message = `The path of ${file} has a space in it (in the name of the repository's folder, of a folder around it or of the file), and the debugger cannot place a stop in server code that Vite runs from such a path, so the server stop was refused before anything started. Page stops work there.`
  return new StudyError(
    'VITE_UNSUPPORTED',
    message,
    message,
    SPACE_IN_PATH_RECOVERY,
    undefined,
    { reason: 'server-stop-path-with-space', file, sideEffects: 'none' },
  )
}

/**
 * Refuses a server stop of a `vite-dev` run whose Vite is older than {@link VITE_SERVER_STOP_MINIMUM_MAJOR}.
 *
 * Why it exists: Codebook proves the line of a server stop where a newer Vite hands a module to its runner; an older one runs its server code another way, so nothing would prove which line ran. Called by {@link viteServerCodeRefusal}, before anything listens.
 * @returns The `VITE_UNSUPPORTED` refusal, `details.reason` `server-stop-vite-version`.
 * @example
 * serverStopViteMajorRefusal().details?.reason // => 'server-stop-vite-version'
 */
function serverStopViteMajorRefusal(): StudyError {
  const message = `The app's Vite is older than ${VITE_SERVER_STOP_MINIMUM_MAJOR}. Such a dev server runs server code in a way in which Codebook cannot prove the line that ran, so the server stop was refused before the server listened. Browser stops work with this Vite.`
  return new StudyError(
    'VITE_UNSUPPORTED',
    message,
    message,
    SERVER_STOP_VITE_MAJOR_RECOVERY,
    undefined,
    { reason: 'server-stop-vite-version', sideEffects: 'none' },
  )
}

/**
 * Refuses a server stop of a `vite-dev` run whose app runs server code outside the Vite process: in a worker thread, in another process or in workerd.
 *
 * Why it exists: Codebook debugs the process it starts, and a breakpoint in code another one runs would never pause; the refusal comes before anything listens and names the tool. One environment that Vite cannot run itself is enough, because nothing tells before the request which environment runs the stop's file. Called by {@link launchViteDevelopmentServer} on the launcher's facts.
 * @param runtime - What the launcher reported; absent when it reported nothing, which proves nothing and is refused too.
 * @returns The `VITE_UNSUPPORTED` refusal (`details.reason` `server-code-outside-vite`); `undefined` when Vite runs every server environment in its own process.
 * @example
 * viteServerCodeRefusal({ environments: [{ name: 'ssr', inProcess: true }], foreignRuntimes: [] }) // => undefined
 * viteServerCodeRefusal({ environments: [{ name: 'ssr', inProcess: false }], foreignRuntimes: ['Nitro'] })?.details?.runtimes // => ['Nitro']
 */
export function viteServerCodeRefusal(
  runtime: ViteServerRuntimeFacts | undefined,
): StudyError | undefined {
  // A Vite that names no environment is one from before they existed.
  if (runtime?.environments.length === 0) return serverStopViteMajorRefusal()
  const outside = (runtime?.environments ?? []).filter(
    ({ inProcess }) => !inProcess,
  )
  if (runtime && outside.length === 0) return undefined
  const names = outside.map(({ name }) => name)
  const known = VITE_FOREIGN_SERVER_RUNTIMES.filter(({ name }) =>
    runtime?.foreignRuntimes.includes(name),
  )
  const where =
    known.length > 0
      ? known.map(({ name, place }) => `${name} runs it in ${place}`).join('; ')
      : 'a plugin runs it in a worker, another process or another runtime'
  const message = `The server code of this app does not run in the Vite dev server's own process: ${where}${names.length > 0 ? ` (Vite environment ${names.join(', ')})` : ''}. Codebook can pause server code only in the process it starts, so the server stop was refused before the server listened.`
  return new StudyError(
    'VITE_UNSUPPORTED',
    message,
    message,
    SERVER_CODE_OUTSIDE_RECOVERY,
    undefined,
    {
      reason: 'server-code-outside-vite',
      runtimes: known.map(({ name }) => name),
      environments: names,
      sideEffects: 'none',
    },
  )
}
