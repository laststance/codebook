// Preloaded by Bun for a `loader: "bun"` node-server run (`bun --no-install --preload <this file> <entry>`, launched by `launchNodeServer`).
// It must stay free of extension imports: Bun loads it into the learner's server process before the server's own entry. It imports only Node's built-in modules and the request-context holder, which imports only Node's built-in modules too.
import * as inspector from 'node:inspector'
import { basename } from 'node:path'

import {
  CODEBOOK_REQUEST_HEADER,
  installRequestContextHolder,
  noteRequestValue,
  requestValueOf,
  type RequestContextHolder,
} from './runtimeSupport/requestContextHolder'

/** The environment variable that names the one process this bootstrap opened an inspector in; children inherit it and so recognise they are not that process. */
const INSPECTOR_OWNER_ENV = 'CODEBOOK_BUN_INSPECTOR_PID'

/** The file name this bootstrap is bundled as; its own `--preload`-style entries are found by it. */
const BOOTSTRAP_FILE_NAME = 'bunInspectorBootstrap.js'

/** The execArgv flags that load a module before the entry; each takes the module as its next argument or after `=`. */
const PRELOAD_FLAGS = new Set(['--preload', '--require', '-r', '--import'])

/**
 * Removes this bootstrap's own preload entries from `process.execArgv`, so a default `child_process.fork()` does not hand the bootstrap on to a child.
 *
 * Why it exists: Bun 1.4.5 passes the parent's `--preload` to a forked child; the child would open another inspector and wait for a debugger nobody answers.
 * When it runs: once, in the launched process, after the bootstrap has run.
 * What calls it: {@link openInspectorAndWait}.
 *
 * @example
 * ```ts
 * // execArgv ['--preload', '/x/bunInspectorBootstrap.js'] becomes []
 * ```
 */
function forgetOwnPreloadEntries(): void {
  const kept: string[] = []
  const argv = process.execArgv
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    const [flag, inlineValue] = arg.split(/=(.*)/s, 2)
    const isPreloadFlag = PRELOAD_FLAGS.has(flag!)
    // `--preload=<file>` form carries the module inline; the spaced form carries it in the next argument.
    const value = inlineValue ?? (isPreloadFlag ? argv[index + 1] : undefined)
    if (isPreloadFlag && value && basename(value) === BOOTSTRAP_FILE_NAME) {
      if (inlineValue === undefined) index += 1
      continue
    }
    kept.push(arg)
  }
  argv.splice(0, argv.length, ...kept)
}

/** Any function a server option holds, called as `Reflect.apply` calls it. */
type OptionFunction = Parameters<typeof Reflect.apply>[0]

/**
 * Describes one option the wrapped server options carry as their own.
 * @param value - The option's value.
 * @returns A writable, enumerable, configurable own property.
 * @example Object.create(options, { fetch: ownOption(wrapped) })
 */
function ownOption(value: unknown): PropertyDescriptor {
  return { value, enumerable: true, writable: true, configurable: true }
}

/**
 * Tells whether a value is a plain object (an object literal), as a per-method route (`{ GET, POST }`) or the `routes` table is; a `Response`, an HTML import or `false` is not.
 * @param value - Any value of the server options.
 * @returns `true` for an object whose prototype is `Object.prototype` or `null`.
 * @example isPlainObject({ GET: handler }) // => true
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Wraps one request handler of `Bun.serve` (its `fetch`, or a function of its `routes`) so it runs in the context of the Codebook request it serves.
 * Why it exists: the request's `x-codebook-request` value then follows all work the handler starts, so a declared stop tells the declared request's own work from work the sign-in or the server itself started (Issue 388, O1). A request no Codebook run sent runs with no context.
 * Called by {@link routeInRequestContext} and {@link optionsInRequestContext}.
 * @param holder - The process's holder.
 * @param handler - The server's own handler.
 * @returns A handler that records the request's value and calls the server's handler in its context, with the same `this` and arguments.
 * @example handlerInRequestContext(holder, fetch)(request, server) // fetch runs in 'run-1/declared' for x-codebook-request: run-1/declared
 */
function handlerInRequestContext(
  holder: RequestContextHolder,
  handler: OptionFunction,
): OptionFunction {
  return function handleInRequestContext(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    const [request] = args
    const value = requestValueOf(
      request instanceof Request
        ? request.headers.get(CODEBOOK_REQUEST_HEADER)
        : undefined,
    )
    if (value !== undefined) noteRequestValue(holder, value)
    return holder.store.run(value, () => Reflect.apply(handler, this, args))
  }
}

/**
 * Wraps one entry of `Bun.serve`'s `routes`: a handler, or each method's handler of a per-method object.
 * @param holder - The process's holder.
 * @param route - The entry the server declared.
 * @returns The entry with its handlers wrapped; a `Response`, an HTML import or `false`, which Bun serves itself, as it was.
 * @example routeInRequestContext(holder, { GET: list, POST: create }) // => { GET: <list in context>, POST: <create in context> }
 */
function routeInRequestContext(
  holder: RequestContextHolder,
  route: unknown,
): unknown {
  if (typeof route === 'function') return handlerInRequestContext(holder, route)
  // A per-method object keeps every method, each handler in the context of the request it serves.
  if (!isPlainObject(route)) return route
  return Object.fromEntries(
    Object.entries(route).map(([method, handler]) => [
      method,
      typeof handler === 'function'
        ? handlerInRequestContext(holder, handler)
        : handler,
    ]),
  )
}

/**
 * Builds the options `Bun.serve` receives from the server's own: its `fetch` and its `routes` handlers in the context of the Codebook request each serves.
 * Why it exists: Bun hands both `fetch` and the `routes` handlers (Elysia declares its routes there) the request, and the default export's `fetch` reaches `Bun.serve` too (Bun 1.4.5, Issue 388).
 * Called by the `Bun.serve` and the server `reload` that {@link handOptionsInRequestContext} installs.
 * @param holder - The process's holder.
 * @param options - What the server passed to `Bun.serve`.
 * @returns An object that inherits every option from the server's own and carries the wrapped handlers as its own; anything that is no object as it was.
 * @example optionsInRequestContext(holder, { port: 3000, fetch }).port // => 3000
 */
function optionsInRequestContext(
  holder: RequestContextHolder,
  options: unknown,
): unknown {
  if (typeof options !== 'object' || options === null) return options
  const fetch: unknown = Reflect.get(options, 'fetch')
  const routes: unknown = Reflect.get(options, 'routes')
  // Every other option stays on the server's own object, so what Bun reads through its prototype stays as the server wrote it.
  return Object.create(options, {
    ...(typeof fetch === 'function'
      ? { fetch: ownOption(handlerInRequestContext(holder, fetch)) }
      : {}),
    ...(isPlainObject(routes)
      ? {
          routes: ownOption(
            Object.fromEntries(
              Object.entries(routes).map(([path, route]) => [
                path,
                routeInRequestContext(holder, route),
              ]),
            ),
          ),
        }
      : {}),
  })
}

/**
 * Replaces a method that takes server options (`Bun.serve`, or a server's `reload`) with one that hands the same options on with their request handlers in the context of the Codebook request each serves.
 * @param owner - The object that holds the method.
 * @param name - The method's name.
 * @param holder - The process's holder.
 * @param afterCall - Called with what the method returned (the server `Bun.serve` started), so its own `reload` is replaced too.
 * @example handOptionsInRequestContext(Bun, 'serve', holder, (server) => …)
 */
function handOptionsInRequestContext(
  owner: object,
  name: 'serve' | 'reload',
  holder: RequestContextHolder,
  afterCall?: (returned: unknown) => void,
): void {
  const method: unknown = Reflect.get(owner, name)
  if (typeof method !== 'function') return
  // A method that cannot be replaced stays the server's own: its stops are judged by the request window.
  Reflect.set(
    owner,
    name,
    function withRequestContext(
      this: unknown,
      options: unknown,
      ...rest: unknown[]
    ): unknown {
      const returned: unknown = Reflect.apply(method, this, [
        optionsInRequestContext(holder, options),
        ...rest,
      ])
      afterCall?.(returned)
      return returned
    },
  )
}

/**
 * Keeps the request context of a Bun server: installs the holder and replaces `Bun.serve`, and the `reload` of every server it starts, with methods that hand the same options on with their handlers in the context of the Codebook request each serves.
 * Why it exists: a debugger evaluate on a declared stop's paused frame reads the holder to tell which request's handling started the stopped work (Issue 388, O1); `Bun.serve` is writable, so the replacement is an assignment (Bun 1.4.5). A `node:http` server run on Bun does not pass `Bun.serve` and publishes no request-start channel there (Bun 1.4.5), so its stops are judged by the request window.
 * When it runs: once, at preload, in the launched process only, before the server's entry runs.
 * @example
 * ```ts
 * keepRequestContext() // Bun.serve({ fetch }) now runs fetch in the request's context
 * ```
 */
function keepRequestContext(): void {
  const holder = installRequestContextHolder()
  const bun: unknown = Reflect.get(globalThis, 'Bun')
  if (!holder || typeof bun !== 'object' || bun === null) return
  handOptionsInRequestContext(bun, 'serve', holder, (server) => {
    // A server that swaps its handlers later (`server.reload`) keeps them in the request's context too.
    if (typeof server === 'object' && server !== null)
      handOptionsInRequestContext(server, 'reload', holder)
  })
}

/**
 * Tells whether this process is the one the run launched, and marks it as such for its children.
 * Why it exists: Bun hands the preload on to a forked child (Bun 1.4.5); a child that inherited {@link INSPECTOR_OWNER_ENV} naming another pid is no process a debugger attaches to, so it neither opens an inspector nor keeps a request context.
 * @returns `false` in a forked helper; `true` in the launched process, whose pid the marker then names.
 * @example claimLaunchedProcess() // => true in the launched server
 */
function claimLaunchedProcess(): boolean {
  // A marker naming another process means this is a child of the launched server: stay out of its way.
  const owner = process.env[INSPECTOR_OWNER_ENV]
  if (owner !== undefined && owner !== String(process.pid)) return false
  process.env[INSPECTOR_OWNER_ENV] = String(process.pid)
  return true
}

/**
 * Opens Bun's Node-compatible inspector on a free loopback port, announces it in Node's words and holds the program until the native JavaScript debugger attaches.
 *
 * Why it exists: Bun's own `--inspect` speaks the WebKit inspector protocol, which VS Code's JavaScript debugger does not; only `node:inspector`'s `open()` serves the Chrome DevTools Protocol endpoint the debugger attaches to (Cycle 0152 probes E1-M1 and M2).
 * When it runs: once, at preload, before Bun loads the server's entry, and only in the launched process ({@link claimLaunchedProcess}): a forked helper does nothing, because no debugger is attached to it. The debugger's `Runtime.runIfWaitingForDebugger` releases the wait; Bun offers no paused entry like Node's `--inspect-brk`, so the run arms its stops once the server listens.
 * What reads it: the run reads the announcement with `readNodeInspectorEndpoint`; Bun may print the same line itself, and the reader accepts the repeat.
 *
 * @example
 * ```ts
 * // bun --no-install --preload dist/bunInspectorBootstrap.js src/index.ts
 * // stderr: Debugger listening on ws://127.0.0.1:52817/0f3c…
 * ```
 */
function openInspectorAndWait(): void {
  forgetOwnPreloadEntries()
  inspector.open(0, '127.0.0.1', false)
  const url = inspector.url()
  // Without an endpoint there is nothing to announce: the run then times out waiting for the announcement and names that failure.
  if (url) process.stderr.write(`Debugger listening on ${url}\n`)
  inspector.waitForDebugger()
}

// Only the launched process keeps the request context and opens the inspector, both before the server's own entry runs.
if (claimLaunchedProcess()) {
  keepRequestContext()
  openInspectorAndWait()
}
