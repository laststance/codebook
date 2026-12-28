import { VITE_DEFAULT_PORT } from '../constants'

/** The part of Vite's `server` settings that says how a browser finds the server's websocket. */
type SocketSettings = Record<string, unknown> | boolean | undefined
/** How Vite's `server.cors.origin` tells which page may load modules; a function answers for itself. */
type AllowedOrigin =
  | string
  | boolean
  | RegExp
  | (string | RegExp)[]
  | ((
      asking: string | undefined,
      answer: (error: Error | null, allowed?: AllowedOrigin) => void,
    ) => void)
type ServerSettings = {
  port?: number
  hmr?: SocketSettings
  ws?: SocketSettings
  cors?: boolean | { origin?: AllowedOrigin }
}

/** The settings that name another address than the one Vite listens at. */
const ADDRESS_KEYS = ['host', 'clientPort', 'protocol']

/** Lets the websocket stay on the address and the port Vite listens at. A port that is Vite's own is no listener of its own, as Vite reads it. */
function keepOwnAddress(settings: SocketSettings, serverPort: number): void {
  // An explicit null, as an unset value reads, holds nothing.
  if (typeof settings !== 'object' || settings === null) return
  for (const key of ADDRESS_KEYS) delete settings[key]
  if (settings.port === serverPort) delete settings.port
}

/** Adds the run's page to the pages a project lets in; `true` and `'*'` let in every page, `false` none on purpose. @example withPage('https://shop.test', 'http://localhost:52011') // => ['https://shop.test', 'http://localhost:52011'] */
function withPage(allowed: AllowedOrigin, page: string): AllowedOrigin {
  if (typeof allowed === 'boolean' || allowed === '*') return allowed
  if (typeof allowed === 'function')
    return (asking, answer): void =>
      asking === page ? answer(null, true) : allowed(asking, answer)
  return Array.isArray(allowed) ? [...allowed, page] : [allowed, page]
}

/** Lets the run's page load modules where the project names the pages that may. */
function letIn(cors: ServerSettings['cors'], page: string): void {
  if (typeof cors === 'object' && cors?.origin !== undefined)
    cors.origin = withPage(cors.origin, page)
}

/**
 * Makes the plugin that keeps a Laravel project's Vite on the address it listens at, and open for the run's page.
 *
 * Why it exists: laravel-vite-plugin writes the address by which the page finds its modules into `public/hot`, and takes it from `server.hmr` when a host stands there: that of a site which Laravel Herd or Valet secured, or the `localhost` that Laravel's documentation names for Sail on WSL. Codebook's browser runs on this machine, and the run seals the modules at the address Vite has. `server.ws` is where Vite 8 keeps the same settings.
 * The page comes from PHP at a port of the run, so its browser asks Vite as another origin. The plugin allows `APP_URL` by itself, but not where the project has a `server.cors.origin` of its own, as Laravel's documentation shows it.
 * Added by the Vite launcher behind the project's plugins, for the page of a Laravel application only.
 *
 * @param page - The page's origin, as the launcher finds it in `APP_URL`.
 * @returns The plugin; it leaves a listener of its own (another `port`, a `server`) as it is, which the settings check refuses.
 * @example createViteOwnAddressPlugin('http://localhost:52011').config.handler({ server: { hmr: { host: 'shop.test' } } }) // the host is gone
 */
export function createViteOwnAddressPlugin(page: string | undefined) {
  return {
    name: 'codebook:own-address',
    enforce: 'post' as const,
    config: {
      order: 'post' as const,
      handler({ server = {} }: { server?: ServerSettings }): void {
        const { port = VITE_DEFAULT_PORT } = server
        keepOwnAddress(server.hmr, port)
        keepOwnAddress(server.ws, port)
        if (page !== undefined) letIn(server.cors, page)
      },
    },
  }
}
