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

/** The server options that hold a route table: Bun takes `static` as one too, and serves it only when `routes` is absent (Bun 1.4.5), so wrapping both leaves that choice to Bun. */
const ROUTE_TABLE_OPTIONS = ['routes', 'static'] as const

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
 * Describes one own property of an object Codebook hands Bun in place of the server's own.
 * @param value - The property's value.
 * @param enumerable - Whether the property is enumerable, as it is on the server's own object.
 * @returns A writable, configurable own property.
 * @example ownProperty(wrapped, false) // => { value: wrapped, enumerable: false, writable: true, configurable: true }
 */
function ownProperty(value: unknown, enumerable: boolean): PropertyDescriptor {
  return { value, enumerable, writable: true, configurable: true }
}

/**
 * Copies a plain object of the server options (a route table, or a per-method route) with each own property's value mapped and its enumerability kept.
 * Why it exists: Bun reads a route table's enumerable paths, and a per-method route's methods whether they are enumerable or not (Bun 1.4.5); a copy of the enumerable keys alone turns a method defined with `Object.defineProperty` into `{}`, which Bun refuses, so the server would not start.
 * Called by {@link routeInRequestContext} and {@link replacedOptions}.
 * @param source - The server's own object.
 * @param mapValue - Maps one property's value, read with the server's own object as a getter's `this`.
 * @returns A new object with the source's prototype and every own string-keyed property of it, each value mapped.
 * @example copyMappingValues(route, wrap) // a route whose GET is not enumerable => { GET: wrap(GET) }, GET still not enumerable
 */
function copyMappingValues(
  source: Record<string, unknown>,
  mapValue: (value: unknown) => unknown,
): unknown {
  const properties = Object.entries(
    Object.getOwnPropertyDescriptors(source),
  ).map(([key, { enumerable = false }]): [string, PropertyDescriptor] => [
    key,
    ownProperty(mapValue(Reflect.get(source, key)), enumerable),
  ])
  return Object.create(
    Reflect.getPrototypeOf(source),
    Object.fromEntries(properties),
  )
}

/**
 * Tells whether a value is a plain object (an object literal), as a per-method route (`{ GET, POST }`) or a route table (`routes`, `static`) is; a `Response`, an HTML import or `false` is not.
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
 * Wraps one request handler of `Bun.serve` (its `fetch`, or a function of its `routes` or `static`) so it runs in the context of the Codebook request it serves.
 * Why it exists: the request's `x-codebook-request` value then follows all work the handler starts, so a declared stop tells the declared request's own work from work the sign-in or the server itself started (Issue 388, O1). A request no Codebook run sent runs with no context.
 * Called by {@link routeInRequestContext} and {@link replacedOptions}.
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
 * Wraps one entry of a route table of `Bun.serve` (`routes` or `static`): a handler, or each method's handler of a per-method object.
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
  // A per-method object keeps every method, enumerable or not, each handler in the context of the request it serves.
  if (!isPlainObject(route)) return route
  return copyMappingValues(route, (handler) =>
    typeof handler === 'function'
      ? handlerInRequestContext(holder, handler)
      : handler,
  )
}

/**
 * Reads the server options Codebook replaces, each with its handlers in the context of the Codebook request it serves: a `fetch` function, and each route table ({@link ROUTE_TABLE_OPTIONS}) that is a plain object.
 * Called by {@link optionsInRequestContext}.
 * @param holder - The process's holder.
 * @param options - What the server passed to `Bun.serve`.
 * @returns The replacements as own properties; none when the server has no `fetch` function and no plain route table.
 * @example replacedOptions(holder, { port: 3000, fetch }) // => { fetch: <own property holding fetch in context> }
 */
function replacedOptions(
  holder: RequestContextHolder,
  options: object,
): PropertyDescriptorMap {
  const replacements: PropertyDescriptorMap = {}
  const fetch: unknown = Reflect.get(options, 'fetch')
  if (typeof fetch === 'function')
    replacements.fetch = ownProperty(
      handlerInRequestContext(holder, fetch),
      true,
    )
  for (const name of ROUTE_TABLE_OPTIONS) {
    const table: unknown = Reflect.get(options, name)
    // Each table is wrapped where the server put it, so which one Bun serves stays Bun's choice.
    if (isPlainObject(table))
      replacements[name] = ownProperty(
        copyMappingValues(table, (route) =>
          routeInRequestContext(holder, route),
        ),
        true,
      )
  }
  return replacements
}

/**
 * Builds the options `Bun.serve` receives from the server's own: its `fetch` and the handlers of its `routes` and `static` in the context of the Codebook request each serves.
 * Why it exists: Bun hands `fetch` and the route tables' handlers (Elysia declares its routes in `routes`) the request, and the default export's `fetch` reaches `Bun.serve` too (Bun 1.4.5, Issue 388). Every other option is read from the server's own object, so a getter of a configuration class (`get port() { return this.#port }`) runs with that object as `this`, as without Codebook.
 * Called by the `Bun.serve` and the server `reload` that {@link handOptionsInRequestContext} installs.
 * @param holder - The process's holder.
 * @param options - What the server passed to `Bun.serve`.
 * @returns
 * - A Proxy whose `fetch`, `routes` and `static` are the wrapped ones, and whose every other option is the server's own, when the server has any of the three
 * - The server's own options when it has none of them, when they are no object, or when reading them failed (its handlers then run without context)
 * @example optionsInRequestContext(holder, new ServerOptions(3000)).port // => 3000, from the class's own getter
 */
function optionsInRequestContext(
  holder: RequestContextHolder,
  options: unknown,
): unknown {
  if (typeof options !== 'object' || options === null) return options
  // Codebook's own reads never stop the server from starting: on a failure Bun gets the server's own options.
  try {
    const replacements = replacedOptions(holder, options)
    if (Object.keys(replacements).length === 0) return options
    return new Proxy(Object.create(options, replacements), {
      // A replaced option is the copy's own; every other one is read from the server's object, which a getter then has as `this`.
      get: (copy: object, key) =>
        Object.hasOwn(copy, key)
          ? Reflect.get(copy, key)
          : Reflect.get(options, key, options),
    })
  } catch {
    return options
  }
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
