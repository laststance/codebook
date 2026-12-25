import { VITE_FOREIGN_SERVER_RUNTIMES } from './constants'
import { StudyError } from './errors'
import type { ViteServerRuntimeFacts } from './utils/describeViteServerRuntime'
import { viteHelpAnchor } from './viteRefusals'

/** The recovery of a server stop in code that does not run in the Vite process; it names no value, because a recovery override reaches MCP unsanitized. */
const SERVER_CODE_OUTSIDE_RECOVERY = `Tell the learner this app's server code does not run in the Vite dev server's own process, so Codebook cannot pause it (details.runtimes names the tool, details.environments the Vite environments); never edit the project to change that. Explain the server code from its source and say it was not observed, or pause the page's side of the same click with browser stops. Recovery: fix the configuration, then one new start. No server listened, no browser opened and no input was sent. See ${viteHelpAnchor('VITE_UNSUPPORTED')}.`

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
