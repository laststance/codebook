import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import { removeTestFolder } from './removeTestFolder'

/** What the stub `vite` package does when a test starts it, written to `stub-vite.json` in the package root. */
export type StubViteBehavior = {
  /** The port the stub's config resolves, unless the launcher passes one. */
  port: number
  /** `server` settings the stub's resolved config carries, such as `{ "https": true }`. */
  server?: Record<string, unknown>
  /** Makes the stub's config turn on `server.https` unless this environment variable is `0`, as the config of `examples/board` in `solidjs/solid` does. */
  httpsUnless?: string
  /** Top-level resolved config values, such as `{ "base": "/app/" }`. */
  config?: Record<string, unknown>
  /** Names of environment variables the stub's config prints as `ENV NAME=value`. */
  logEnv?: string[]
  /** Lines the stub's config prints to stdout while it loads. */
  logLines?: string[]
  /** Makes the stub print `CWD <working directory>` while it loads, so a test sees the folder the launcher ran in. */
  logCwd?: boolean
  /** A message the stub's config throws while it loads. */
  throws?: string
  /** A module the stub's config imports while it loads, as a config names its framework's plugin: Node's own error ends the load when it is missing. */
  importsModule?: string
  /** Makes the stub write a transient `<config file>.timestamp-*.mjs` file beside the config it was given (default `vite.config.ts`) and not remove it. */
  leaveTimestampFile?: boolean
  /** Messages the stub's config sends over the launcher's IPC channel while it loads, as project code calling `process.send` would. */
  sendsMessages?: unknown[]
  /** A folder (relative to the root) the stub's resolved config names as its `envDir`. */
  envDirName?: string
  /** A message the stub's `listen` rejects with. */
  listenThrows?: string
  /** Makes the stub never answer `createServer`. */
  hangs?: boolean
  /** Makes the stub's `printUrls` print nothing, as a project's `logLevel: 'silent'` does. */
  silent?: boolean
  /** A folder (relative to the package root) a project config's own `root` names; an inline `root` wins over it, as in Vite. */
  projectRoot?: string
  /** Makes the stub's process exit with this code while loading. */
  exits?: number
  /** Gives the stub a client dependency optimizer whose one discovered dependency stays in processing this long (milliseconds) from the moment the launcher is first asked whether the optimizer is idle. */
  optimizerBusyMs?: number
  /** The module graph the stub's client environment serves, keyed by served URL: `transformRequest(url)` answers `{ code }` (or throws), and `getModuleByUrl(url)` answers `{ file, staticImportedUrls }` once the URL was transformed. */
  graph?: Record<
    string,
    { file: string; code?: string; imports?: string[]; throws?: boolean }
  >
  /** The optimizer's `metadata.optimized` entries (`src` and `file`), keyed by dependency name; gives the stub a client dependency optimizer. */
  optimized?: Record<string, { src: string; file: string }>
  /** Variables the stub's config sets in `process.env` while it loads, as a config that loads an env file itself (`process.loadEnvFile`, `dotenv/config`) does. */
  setsEnv?: Record<string, string>
  /** Overrides the stub HTTP response (status, content-type, optional location header, body) for entry-page HTML readiness tests. */
  entryResponse?: {
    status: number
    contentType?: string
    location?: string
    body: string
  }
  /** Delays `createServer()` resolution by this many milliseconds so a test can deliver `SIGTERM` mid-`createServer`. */
  createServerDelayMs?: number
  /** Absolute file path where the stub appends one line per `server.close()` call so tests verify idempotent shutdown (`closeCount === 1`). */
  closeLogPath?: string
  /** Makes `environments.client.moduleGraph` throw when accessed by transform-evidence verification, testing fail-closed IPC recovery. */
  moduleGraphThrows?: boolean
  /** Runs the observer plugin hooks on one raw-JS module and populates `urlToModuleMap` for positive forked-launcher IPC testing. */
  transformFixture?: {
    url: string
    id: string
    file: string
    preCode: string
    postCode: string
  }
  /**
   * Gives the stub a server environment, as every Vite since 6 has one, that runs one module of the app for each POST request, the way Vite's module runner does: the module's text with its inline source map, evaluated inside an async function. `file` is the module's path relative to the root; it holds one exported function named like the last segment of the request's path, whose `export` is on line 1. The answer is what the function returns for the request's body.
   * `fetchedFirst` makes a plugin fetch the module before the runner does and without its line offset, as the style collector of `solidjs/solid`'s plugin does. `plugin` adds a plugin of that name, and `runsElsewhere` makes Vite unable to run the environment itself, as Nitro's and Cloudflare's plugins do.
   */
  serverModule?: {
    file: string
    fetchedFirst?: boolean
    plugin?: string
    runsElsewhere?: boolean
  }
}

/** A temporary package root that holds a stub `vite` package. */
export type ViteRepository = {
  root: string
  /** Rewrites the stub's behavior. */
  behave(behavior: StubViteBehavior): Promise<void>
}

/** The stub package's ESM entry: a `createServer` that reads `stub-vite.json`, reports a config the test controls, and listens on a tiny HTTP server. */
const STUB_ENTRY = `
import { createServer as createHttpServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
export const version = '8.3.5'
export function searchForWorkspaceRoot(current) {
  return current
}
export function loadEnv(mode, directory, prefix) {
  // Like Vite: the env files first, then every process.env entry with the prefix wins (an empty prefix matches all of them).
  let fileValues = {}
  try {
    // Like Vite's dotenv-expand: \${NAME} reads the real environment.
    fileValues = Object.fromEntries(
      readFileSync(join(directory, '.env'), 'utf8').split('\\n').flatMap((line) => {
        // Like dotenv: NAME=value, NAME: value and export NAME=value define a variable; a comment or any other line is skipped.
        const match = line.match(/^\\s*(?:export\\s+)?([\\w.-]+)\\s*[=:]\\s*(.*)$/)
        if (!match) return []
        const [, name, rest] = match
        return [[name, rest.replace(/\\$\\{(\\w+)\\}/g, (_match, variable) => globalThis.process.env[variable] ?? '')]]
      }),
    )
  } catch {}
  const processValues = Object.fromEntries(
    Object.entries(globalThis.process.env).filter(([name]) => name.startsWith(prefix)),
  )
  return { ...fileValues, ...processValues }
}
export const isRunnableDevEnvironment = (environment) => environment.isRunnable === true
/** The lines new AsyncFunction and the runner's own first line put before a module, which Vite's runner names as startOffset. */
const RUNNER_OFFSET = 3
function serverEnvironmentOf(serverModule, root) {
  const file = join(root, serverModule.file)
  let result
  return {
    config: { consumer: 'server' },
    isRunnable: !serverModule.runsElsewhere,
    file,
    // Like Vite's graph: the shared result of the module's transform, whose map stays as the transform made it.
    moduleGraph: { getModuleById: (id) => (id === file ? { transformResult: result } : undefined) },
    // Like Vite's fetchModule: the first caller writes the map into the shared result's code, shifted by the offset it names.
    async fetchModule(url, _importer, options = {}) {
      const source = await readFile(url, 'utf8')
      if (!result) {
        // Column 0 of line 1 is column 7 of the file, where 'export ' was; every other line kept its place.
        const mappings = 'AAAO;AACP' + ';AACA'.repeat(source.split('\\n').length - 2)
        result = {
          code: source.replace(/^export /, '').trimEnd(),
          map: { version: 3, file: url, sources: [basename(url)], sourcesContent: [source], names: [], mappings },
        }
      }
      if (!result.code.includes('sourceMappingSource')) {
        const map = { ...result.map, mappings: ';'.repeat(options.startOffset ?? 0) + result.map.mappings }
        result.code += '\\n//# sourceURL=' + url + '\\n//# sourceMappingSource=vite-generated\\n//# sourceMappingURL=data:application/json;base64,' + Buffer.from(JSON.stringify(map)).toString('base64') + '\\n'
      }
      return { code: result.code, id: url }
    },
  }
}
/** Runs a server module as Vite's ESModulesEvaluator does and calls one of its functions. */
async function runServerFunction(environment, name, input) {
  if (environment.fetchedFirst) await environment.fetchModule(environment.file)
  const { code } = await environment.fetchModule(environment.file, undefined, { startOffset: RUNNER_OFFSET })
  const AsyncFunction = (async () => {}).constructor
  const exports = {}
  await new AsyncFunction('__vite_ssr_exports__', '"use strict";__vite_ssr_exports__.' + name + ' = (input) => ' + name + '(input);\\n' + code)(exports)
  return exports[name](input)
}
export async function createServer(inline) {
  const cwd = globalThis.process.cwd()
  const behavior = JSON.parse(await readFile(join(cwd, 'stub-vite.json'), 'utf8'))
  // Vite: an inline root wins over the project config's root, which wins over the working directory.
  const root = inline.root ?? (behavior.projectRoot ? join(cwd, behavior.projectRoot) : cwd)
  for (const [name, value] of Object.entries(behavior.setsEnv ?? {})) globalThis.process.env[name] = value
  for (const line of behavior.logLines ?? []) console.log(line)
  if (behavior.logCwd) console.log('CWD ' + cwd)
  for (const name of behavior.logEnv ?? []) console.log('ENV ' + name + '=' + (globalThis.process.env[name] ?? ''))
  for (const message of behavior.sendsMessages ?? []) globalThis.process.send(message)
  if (behavior.exits !== undefined) globalThis.process.exit(behavior.exits)
  if (behavior.hangs) await new Promise(() => {})
  if (behavior.createServerDelayMs !== undefined)
    await new Promise((resolve) => setTimeout(resolve, behavior.createServerDelayMs))
  if (behavior.throws) throw new Error(behavior.throws)
  if (behavior.importsModule) await import(behavior.importsModule)
  let timestamp
  if (behavior.leaveTimestampFile) {
    const configPath = resolve(cwd, inline.configFile ?? 'vite.config.ts')
    timestamp = join(dirname(configPath), basename(configPath) + '.timestamp-1730000000-abc.mjs')
    await writeFile(timestamp, 'export default {}')
  }
  const port = inline.server.port ?? behavior.port
  const config = {
    root,
    base: '/',
    cacheDir: inline.cacheDir ?? join(cwd, 'node_modules/.vite'),
    mode: inline.mode ?? 'development',
    appType: 'spa',
    configFile: join(cwd, 'vite.config.ts'),
    ...(behavior.envDirName ? { envDir: join(cwd, behavior.envDirName) } : {}),
    ...behavior.config,
    server: {
      port,
      host: inline.server.host,
      ...(behavior.httpsUnless && globalThis.process.env[behavior.httpsUnless] !== '0' ? { https: {} } : {}),
      ...behavior.server,
    },
  }
  // The inline settings the launcher passed, for a test to read (plugins are reported by name).
  // Written inside the stub package folder so no file appears in the app's own folders.
  await writeFile(new URL('./inline-config.json', import.meta.url), JSON.stringify({
    pluginNames: (inline.plugins ?? []).map((plugin) => plugin.name),
    pluginEnforce: (inline.plugins ?? []).map((plugin) => plugin.enforce),
    cacheDir: inline.cacheDir,
    optimizeDeps: inline.optimizeDeps,
    fsAllow: inline.server.fs?.allow,
  }))
  let optimizer
  const transformed = new Set()
  const urlToModuleMap = new Map()
  const parseSimpleEsm = (source) => {
    const body = []
    const regex = /^import\\s+[^\\n]*?\\s+from\\s+(['"])([^'"\\n]*)\\1/gm
    let match
    while ((match = regex.exec(source)) !== null) {
      const literal = match[1] + match[2] + match[1]
      const litStart = match.index + match[0].length - literal.length
      body.push({
        type: 'ImportDeclaration',
        start: match.index,
        end: match.index + match[0].length,
        source: { type: 'Literal', start: litStart, end: litStart + literal.length, value: match[2], raw: literal },
      })
    }
    return { type: 'Program', start: 0, end: source.length, body }
  }
  const serverPlugins = [...(inline.plugins ?? []), { name: 'vite:client-inject' }, { name: 'vite:import-analysis' }, ...(behavior.serverModule?.plugin ? [{ name: behavior.serverModule.plugin }] : [])]
  const ssr = behavior.serverModule && Object.assign(serverEnvironmentOf(behavior.serverModule, root), { fetchedFirst: behavior.serverModule.fetchedFirst })
  // Like Vite's, the HTTP server exists before it listens.
  const http = createHttpServer((request, response) => {
    if (behavior.entryResponse) {
      response.statusCode = behavior.entryResponse.status
      if (behavior.entryResponse.contentType !== undefined)
        response.setHeader('content-type', behavior.entryResponse.contentType)
      if (behavior.entryResponse.location !== undefined)
        response.setHeader('location', behavior.entryResponse.location)
      response.end(behavior.entryResponse.body)
      return
    }
    if (ssr && request.method === 'POST') {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', async () => {
        const name = request.url.split('?')[0].split('/').at(-1)
        response.end(JSON.stringify(await runServerFunction(ssr, name, body)))
      })
      return
    }
    response.setHeader('content-type', 'text/html')
    response.end('<html></html>')
  })
  const server = {
    config: { ...config, plugins: serverPlugins },
    httpServer: http,
    async listen() {
      if (behavior.listenThrows) throw new Error(behavior.listenThrows)
      await new Promise((resolve, reject) => {
        http.once('error', reject)
        http.listen(port, '127.0.0.1', resolve)
      })
    },
    environments: {
      client: {
        plugins: serverPlugins,
        config: { cacheDir: config.cacheDir, plugins: serverPlugins, consumer: 'client' },
        // Like Vite's, a module is in the graph only after it was transformed.
        async transformRequest(url) {
          const entry = behavior.graph?.[url]
          if (!entry || entry.throws) throw new Error('cannot transform ' + url)
          transformed.add(url)
          return { code: entry.code ?? '' }
        },
        get moduleGraph() {
          if (behavior.moduleGraphThrows)
            throw new Error('moduleGraph getter threw')
          return {
            urlToModuleMap,
            async getModuleByUrl(url) {
              const entry = behavior.graph?.[url]
              if (!entry || !transformed.has(url)) return undefined
              return { file: entry.file, staticImportedUrls: new Set(entry.imports ?? []) }
            },
          }
        },
        // The busy period starts when the launcher first reads the optimizer, so a slow start never shortens it.
        get depsOptimizer() {
          if (behavior.optimizerBusyMs === undefined && !behavior.optimized) return undefined
          optimizer ??= {
            metadata: {
              discovered: behavior.optimizerBusyMs === undefined ? {} : { late: { processing: new Promise((resolve) => setTimeout(resolve, behavior.optimizerBusyMs)) } },
              optimized: behavior.optimized ?? {},
            },
          }
          return optimizer
        },
      },
      ...(ssr ? { ssr } : {}),
    },
    printUrls() {
      if (behavior.silent) return
      console.log('  Local:   http://127.0.0.1:' + port + '/')
    },
    async close() {
      if (behavior.closeLogPath) {
        const { appendFile } = await import('node:fs/promises')
        await appendFile(behavior.closeLogPath, 'close\\n')
      }
      await new Promise((resolve) => (http.listening ? http.close(resolve) : resolve()))
    },
  }
  if (behavior.transformFixture) {
    const fixture = behavior.transformFixture
    for (const plugin of inline.plugins ?? []) {
      plugin.configResolved?.(server.config)
      plugin.configureServer?.(server)
      plugin.buildStart?.call({ parse: parseSimpleEsm })
      plugin.transform?.call({ environment: { name: 'client' }, parse: parseSimpleEsm }, fixture.preCode, fixture.id)
    }
    urlToModuleMap.set(fixture.url, { id: fixture.id, file: fixture.file, transformResult: { code: fixture.postCode } })
  }
  return server
}
`

/**
 * Finds a TCP port nothing listens on, for a stub Vite server.
 * @returns The free port.
 * @example
 * const port = await freePort() // => 51789
 */
export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise((resolve) => server.close(resolve))
  return port
}

/**
 * Creates a temporary package root with a stub `vite` package the test controls, for tests of the Vite launcher and workspace checks.
 * @param context - The test context, which removes the folder when the test ends.
 * @param options - The `scripts.dev` text and the stub's `vite` package fields.
 * @returns The package root and a function that rewrites the stub's behavior.
 * @example
 * const repository = await createViteRepository(context, { dev: 'vite' })
 */
export async function createViteRepository(
  context: TestContext,
  options: {
    dev?: string
    predev?: string
    viteVersion?: string
    engines?: string
  } = {},
): Promise<ViteRepository> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-vite-')))
  context.after(async () => {
    await removeTestFolder(root)
  })
  await mkdir(join(root, 'node_modules/vite'), { recursive: true })
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'stub-app',
      scripts: {
        dev: options.dev ?? 'vite',
        ...(options.predev === undefined ? {} : { predev: options.predev }),
      },
    }),
  )
  await writeFile(
    join(root, 'node_modules/vite/package.json'),
    JSON.stringify({
      name: 'vite',
      version: options.viteVersion ?? '8.3.5',
      type: 'module',
      engines: { node: options.engines ?? '^20.19.0 || >=22.12.0' },
      exports: {
        '.': { import: './index.mjs' },
        './package.json': './package.json',
      },
    }),
  )
  await writeFile(join(root, 'node_modules/vite/index.mjs'), STUB_ENTRY)
  const behave = (behavior: StubViteBehavior): Promise<void> =>
    writeFile(join(root, 'stub-vite.json'), JSON.stringify(behavior))
  await behave({ port: 5173 })
  return { root, behave }
}
