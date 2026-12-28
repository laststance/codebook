import { realpath } from 'node:fs/promises'
import type { Server } from 'node:http'
import { open as openInspector, url as inspectorUrl } from 'node:inspector'
import { basename, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setFlagsFromString } from 'node:v8'

import {
  PHP_MASKED_VALUE_MIN_CHARS,
  VITE_DEFAULT_PORT,
  VITE_LOOPBACK_HOST,
  VITE_ERROR_LINE_LIMIT_CHARS,
  VITE_ERROR_LINE_WITHHELD_SENTENCE,
  VITE_LAUNCHER_MESSAGES,
  VITE_LIBRARY_CACHE_FOLDER_NAME,
  VITE_DEFAULT_ENV_PREFIX,
  VITE_MASKED_VALUE_MIN_CHARS,
  VITE_MODE_ENV_NAMES,
} from './constants'
import { ForeignDevFiles } from './foreignDevFiles'
import { KeptProcessGroup } from './keptProcessGroup'
import { V8_BASELINE_TIER_OFF_FLAG } from './runtimeSupport/constants'
import { describeViteServerRuntime } from './utils/describeViteServerRuntime'
import { findViteConfigFileName } from './utils/findViteConfigFileName'
import { foldersUpTo } from './utils/foldersUpTo'
import { hasOwnHmrListener } from './utils/hasOwnHmrListener'
import { isMissingModuleError } from './utils/isMissingModuleError'
import { isViteLauncherCommand } from './utils/isViteLauncherCommand'
import { isViteLauncherLibraryOptions } from './utils/isViteLauncherLibraryOptions'
import type { LaravelDevFileTimes } from './utils/laravelDevFileTimes'
import { maskKnownValues } from './utils/maskKnownValues'
import { proveServerSourceMaps } from './utils/proveServerSourceMaps'
import { secretSettingValues } from './utils/secretSettingValues'
import { createViteOwnAddressPlugin } from './utils/viteOwnAddressPlugin'
import { ViteRequestTracker } from './utils/viteRequestTracker'
import {
  createViteTransformObserver,
  type ViteObservedModuleGraph,
} from './utils/viteTransformObserver'
import {
  waitForViteOptimizerIdle,
  type ViteDependencyOptimizer,
} from './utils/waitForViteOptimizerIdle'
import {
  walkViteLibraryModules,
  type ViteWalkEnvironment,
} from './utils/walkViteLibraryModules'
import { withParsedUrlSpellings } from './utils/withParsedUrlSpellings'
import type {
  ProcessKeeperOptions,
  ProcessKeeperReport,
  ViteLauncherCommand,
  ViteLauncherLibraryOptions,
  ViteLauncherOptions,
  ViteLibraryModulesCommand,
  ViteLauncherPhase,
  ViteLauncherReport,
  ViteModuleTransformEvidenceCommand,
} from './viteLauncherProtocol'
import {
  createLibraryRedirectPlugin,
  readLibraryBlockers,
} from './viteLibraryRedirect'

/** The part of a Vite dev server the launcher uses. */
type ViteServer = {
  config: {
    root: string
    base: string
    cacheDir: string
    mode: string
    envDir?: string | false
    envPrefix?: string | string[]
    configFile?: string
    appType?: string
    plugins: readonly { name: string }[]
    server: {
      port?: number
      host?: string | boolean
      ws?: unknown
      https?: unknown
      origin?: string
      hmr?: unknown
      middlewareMode?: unknown
    }
  }
  listen(): Promise<unknown>
  printUrls(): void
  close(): Promise<void>
  /** What Vite calls when its config or an `.env` file changed. */
  restart?: () => Promise<void>
  httpServer: Pick<
    Server,
    'address' | 'emit' | 'once' | 'prependOnceListener'
  > | null
  /** Vite 6+ environments; the client one owns the dependency optimizer and module graph. */
  environments?: { client?: ViteClientEnvironment }
  /** The page's module graph and transform before Vite 6, which had one of each; later versions keep them as aliases, for their plugins. */
  moduleGraph: ViteClientEnvironment['moduleGraph']
  transformRequest: ViteClientEnvironment['transformRequest']
}

/** What the launcher reads of the part of Vite that serves the page. */
type ViteClientEnvironment = ViteWalkEnvironment & {
  depsOptimizer?: ViteDependencyOptimizer
  moduleGraph: ViteObservedModuleGraph
}

/** The part of the app's Vite module the launcher uses. */
type ViteModule = {
  version: string
  createServer(config: Record<string, unknown>): Promise<ViteServer>
  loadEnv(
    mode: string,
    envDir: string,
    prefixes: string,
  ): Record<string, string>
  searchForWorkspaceRoot(current: string): string
  isRunnableDevEnvironment?: (environment: unknown) => boolean
}

/**
 * Builds the inline settings that make the dev server serve a packed library: the redirect plugin, a private cache, no pre-bundling of the package and file access to the private folder.
 *
 * Why it exists: a library run joins these to the inline config without touching the Example's files. Called by {@link run} when the launcher options declare `library`.
 * Nothing here reads the packed folder, which may still be empty: the build happens between the facts and the listen.
 *
 * @param vite - The app's Vite module (for `searchForWorkspaceRoot`).
 * @param library - The validated library options.
 * @param root - The package root.
 * @returns Inline config fields to spread into `createServer`'s config, plus the `server.fs.allow` list to merge into its `server` field.
 * @example
 * await libraryInlineSettings(vite, library, '/repo/examples/app') // => { plugins: [...], cacheDir: '/tmp/run/vite-cache', optimizeDeps: { exclude: ['lib'] }, fsAllow: [...] }
 */
async function libraryInlineSettings(
  vite: ViteModule,
  library: ViteLauncherLibraryOptions,
  root: string,
): Promise<{
  plugins: unknown[]
  cacheDir: string
  optimizeDeps: { exclude: string[] }
  fsAllow: string[]
}> {
  // An explicit `allow` replaces Vite's default, so the workspace root stays in it; /tmp is /private/tmp on macOS, so the real path is allowed.
  const privateReal = await realpath(library.privateFolder)
  return {
    plugins: [createLibraryRedirectPlugin({ ...library, exampleRoot: root })],
    cacheDir: join(privateReal, VITE_LIBRARY_CACHE_FOLDER_NAME),
    optimizeDeps: { exclude: [library.packageName] },
    fsAllow: [vite.searchForWorkspaceRoot(root), privateReal],
  }
}

/**
 * Reads the values Vite would load from the project's env files or inline into client code, best-effort, so a launcher message can be masked by value.
 *
 * Why it exists: a refusal or saved output must never quote a `.env` secret or a prefixed value of the real environment. Called by {@link run} when it reports env values, facts or a failure.
 *
 * @param vite - The app's Vite module, when it was imported.
 * @param options - The launcher's options (root and mode).
 * @param launchEnvironment - The launcher's environment (names and values) when it started, before Vite or the project's config ran.
 * @param config - The resolved config, once there is one: its `envDir`, `envPrefix` and `mode` are the ones Vite really loaded.
 * @returns The values of at least {@link VITE_MASKED_VALUE_MIN_CHARS} characters; empty when Vite is not loaded or cannot read them.
 * `loadEnv` (not Node's dotenv parser) names and expands the values, so every syntax Vite accepts (`NAME=value`, `NAME: value`, `${VAR}`) is covered. An entry is kept when the launcher's environment did not hold it at start with the same value (an env file defined it, or the project's config set or overwrote it while loading, for example by loading an env file itself) or its name starts with an env prefix (`VITE_` unless the config sets `envPrefix`), which Vite inlines into client code; the mode names ({@link VITE_MODE_ENV_NAMES}) are never kept, so `HOME` or `PATH` stay readable in a refusal. `process.env` is never swapped. Names compare case-sensitively, as `loadEnv` returns them, so an env file's `PATH` stays apart from Windows' `Path`.
 * For a Laravel project only the values that can be secrets are kept ({@link valuesToMask}).
 * Limit: before the config resolved (an import failure, a config that throws or exits) the values come from the package root and the dev script's mode with the default prefix; values of a custom `envDir` are masked only once the config resolved, which is why {@link run} never quotes the error line of a config that failed before it resolved.
 * @example
 * loadedEnvValues(vite, options, new Map([['HOME', '/Users/me']])) // => ['plainsecretvalue']
 */
function loadedEnvValues(
  vite: ViteModule | undefined,
  options: ViteLauncherOptions,
  launchEnvironment: ReadonlyMap<string, string | undefined>,
  config?: ViteServer['config'],
): string[] {
  try {
    const envDir =
      config && typeof config.envDir === 'string' ? config.envDir : options.root
    const mode = config?.mode ?? options.mode ?? 'development'
    const prefixes = envPrefixesOf(config)
    const loaded = vite?.loadEnv(mode, envDir, '') ?? {}
    const own = Object.entries(loaded).filter(
      ([name, value]) =>
        (launchEnvironment.get(name) !== value ||
          prefixes.some((prefix) => name.startsWith(prefix))) &&
        !VITE_MODE_ENV_NAMES.includes(name),
    )
    return valuesToMask(own, options)
  } catch {
    return []
  }
}

/**
 * Picks the values that a message of the launcher must not quote; for a Laravel project by the rules of the run's own mask.
 *
 * Why it exists: every value that is long enough counts as a secret, but the `.env` file of a Laravel project holds the settings of the whole application. With each of them masked, `SESSION_DRIVER=database` would blank the word `database` in the source of the page that the learner reads.
 * Called by {@link loadedEnvValues}.
 * @param settings - The names and values Vite loaded.
 * @param options - The launcher's options.
 * @returns The values; for a Laravel project those that can be secrets, and the secrets inside them.
 * @example valuesToMask([['SESSION_DRIVER', 'database'], ['DB_PASSWORD', 'hunter2-long']], { laravel: true, root: '/repo' }) // => ['hunter2-long']
 */
function valuesToMask(
  settings: ReadonlyArray<[name: string, value: string]>,
  {
    laravel,
    root,
    repositoryRoot = root,
  }: Pick<ViteLauncherOptions, 'laravel' | 'root' | 'repositoryRoot'>,
): string[] {
  if (!laravel)
    return settings
      .map(([, value]) => value)
      .filter((value) => value.length >= VITE_MASKED_VALUE_MIN_CHARS)
  return secretSettingValues(
    settings.map(([name, value]) => ({ name, value })),
    foldersUpTo(root, repositoryRoot).map((folder) => basename(folder)),
  ).filter((value) => value.length >= PHP_MASKED_VALUE_MIN_CHARS)
}

/**
 * Lists the prefixes whose environment variables Vite inlines into client code.
 *
 * Why it exists: {@link loadedEnvValues} must also mask a prefixed value that only the real environment defines. Called by it.
 *
 * @param config - The resolved config, once there is one.
 * @returns The config's `envPrefix` as a list, or `VITE_` when it sets none.
 * @example
 * envPrefixesOf(undefined) // => ['VITE_']
 */
function envPrefixesOf(config?: ViteServer['config']): string[] {
  const configured = config?.envPrefix
  if (configured === undefined) return [VITE_DEFAULT_ENV_PREFIX]
  return typeof configured === 'string' ? [configured] : configured
}

/**
 * Chooses the error line a failure report carries: the masked first line, or none when the config failed before it resolved, with one bit of the error: whether a module is missing ({@link isMissingModuleError}).
 *
 * Why it exists: the config's `envDir` (also one set by an imported base config or a plugin) is unknown before the config resolves, and learning it would mean evaluating the failed config, so quoting the line could print a value of that folder. Called by {@link run} when it reports a failure.
 *
 * @param failure - The error that ended the launch.
 * @param envValues - The env-file values loaded so far.
 * @param configUnresolved - Whether the config had not resolved when the failure happened.
 * @returns The `firstLine` field of the report: the masked line, or the sentence that says why it is withheld, with `isModuleMissing` when the error is about a missing module.
 * @example
 * quotedErrorLine(new Error('boom'), [], false) // => { firstLine: 'boom' }
 */
function quotedErrorLine(
  failure: Error,
  envValues: readonly string[],
  configUnresolved: boolean,
): { firstLine: string; isModuleMissing?: true } {
  if (configUnresolved)
    return {
      firstLine: VITE_ERROR_LINE_WITHHELD_SENTENCE,
      ...(isMissingModuleError(failure) ? { isModuleMissing: true } : {}),
    }
  // The line is masked before it is cut: a value that crosses the cut would leave a fragment the extension's exact-value mask cannot match. A value that is a URL is masked in the URL parser's spelling too, as the extension's mask does.
  return {
    firstLine: maskKnownValues(
      failure.message.split(/\r?\n/)[0] ?? '',
      withParsedUrlSpellings(envValues),
    ).slice(0, VITE_ERROR_LINE_LIMIT_CHARS),
  }
}

/**
 * Names the config file a failure report carries: the resolved config's path, or, for a config that never resolved, the file the learner must open.
 *
 * Why it exists: a config that fails before it resolves reports no path, yet the refusal names the file. Called by {@link run} when it reports a failure.
 *
 * @param resolvedFile - The resolved config's path relative to the root, once there is one.
 * @param configUnresolved - Whether the config had not resolved when the failure happened.
 * @param options - The launcher's options (root and config file).
 * @returns The file name, or `undefined` when the project has no config file.
 * @example
 * failedConfigFile(undefined, true, options) // => 'vite.config.ts'
 */
function failedConfigFile(
  resolvedFile: string | undefined,
  configUnresolved: boolean,
  options: ViteLauncherOptions,
): string | undefined {
  if (resolvedFile || !configUnresolved) return resolvedFile
  return findViteConfigFileName(options.root, options.configFile)
}

/**
 * Gives the part of the server that serves the page, as every supported Vite has it.
 *
 * Why it exists: Vite 6 moved the module graph and the transform of the page into `environments.client`; an older server holds them itself. Called for each command that looks at the page's modules.
 * @param server - The created server.
 * @returns The client environment. Before Vite 6 it names no optimizer, because that Vite shows it to nobody: a dependency it finds late reloads the page, which the run's quiet window then waits out.
 * @example
 * clientEnvironmentOf(server).moduleGraph.getModuleByUrl('/src/main.ts')
 */
function clientEnvironmentOf(server: ViteServer): ViteClientEnvironment {
  return (
    server.environments?.client ?? {
      moduleGraph: server.moduleGraph,
      transformRequest: (url) => server.transformRequest(url),
    }
  )
}

/**
 * Walks Vite's client module graph for one `vite-library-modules` command and sends the answer.
 *
 * Why it exists: the extension needs the served modules of a workspace library before the browser opens. Called by {@link run}'s message handler after the server listens.
 *
 * @param server - The listening Vite server.
 * @param command - The validated command.
 * @param send - Sends a report over the IPC channel.
 * @example
 * void answerLibraryModules(server, command, send)
 */
async function answerLibraryModules(
  server: ViteServer,
  command: ViteLibraryModulesCommand,
  send: (report: ViteLauncherReport) => Promise<void>,
): Promise<void> {
  const found = await walkViteLibraryModules(
    clientEnvironmentOf(server),
    command,
  ).catch(() => undefined)
  await send({
    type: VITE_LAUNCHER_MESSAGES.libraryModulesResult,
    requestId: command.requestId,
    modules: found?.modules ?? [],
    optimizedLibrary: found?.optimizedLibrary ?? false,
    ...(found?.bound === undefined ? {} : { bound: found.bound }),
  })
}

/** Answers one `vite-module-transform-evidence` IPC command against the launcher's pre-`vite:import-analysis` observer and live client module graph. */
async function answerModuleTransformEvidence(
  server: ViteServer,
  command: ViteModuleTransformEvidenceCommand,
  verify: ReturnType<
    typeof createViteTransformObserver
  >['verifyModuleTransform'],
  send: (report: ViteLauncherReport) => Promise<void>,
): Promise<void> {
  let result: ReturnType<typeof verify>
  try {
    result = verify(clientEnvironmentOf(server).moduleGraph, command)
  } catch {
    // Fail closed so a throwing custom/proxied moduleGraph never crashes the live Vite process.
    result = { verified: false }
  }
  await send({
    type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidenceResult,
    requestId: command.requestId,
    verified: result.verified,
    ...(result.changedLines === undefined
      ? {}
      : { changedLines: result.changedLines }),
  })
}

/**
 * Answers one command the extension sends after the launcher listens: the optimizer wait, the library module walk, or a direct plain-JS transform-evidence check.
 *
 * Why it exists: the listening launcher keeps answering commands for the whole run, and each answer runs asynchronously so a long walk never blocks the next command. Called by the launcher's `process.on('message')` handler for every valid command; `listen` and `refuse` mean nothing after listening and are ignored.
 *
 * @param server - The listening Vite dev server.
 * @param command - A command {@link isViteLauncherCommand} accepted.
 * @param verifyTransform - Verifies direct plain-JS import rewrites against the launcher's pre-`vite:import-analysis` observations.
 * @param send - Sends one report to the extension over IPC.
 * @example
 * answerListeningCommand(server, { type: 'vite-await-optimizer' }, observer.verifyModuleTransform, send) // later sends { type: 'vite-optimizer-idle' }
 */
function answerListeningCommand(
  server: ViteServer,
  command: ViteLauncherCommand,
  verifyTransform: ReturnType<
    typeof createViteTransformObserver
  >['verifyModuleTransform'],
  send: (report: ViteLauncherReport) => Promise<void>,
): void {
  if (command.type === VITE_LAUNCHER_MESSAGES.awaitOptimizer) {
    void answerOptimizerIdle(server, send)
    return
  }
  // Async, so a long walk never blocks the other commands.
  if (command.type === VITE_LAUNCHER_MESSAGES.libraryModules) {
    void answerLibraryModules(server, command, send)
    return
  }
  if (command.type === VITE_LAUNCHER_MESSAGES.moduleTransformEvidence)
    void answerModuleTransformEvidence(server, command, verifyTransform, send)
}

/**
 * Reports `vite-optimizer-idle` once Vite's dependency optimizer has nothing left to process, also when the wait fails.
 *
 * Why it exists: the extension waits for the optimizer before it writes the run's inputs, and a failed wait must still answer so the extension never hangs. Called by {@link answerListeningCommand}.
 *
 * @param server - The listening Vite dev server.
 * @param send - Sends one report to the extension over IPC.
 * @returns Settles after the report was sent.
 * @example
 * await answerOptimizerIdle(server, send) // sends { type: 'vite-optimizer-idle' }
 */
async function answerOptimizerIdle(
  server: ViteServer,
  send: (report: ViteLauncherReport) => Promise<void>,
): Promise<void> {
  await waitForViteOptimizerIdle(
    clientEnvironmentOf(server).depsOptimizer,
  ).catch(() => undefined)
  await send({ type: VITE_LAUNCHER_MESSAGES.optimizerIdle })
}

/**
 * Creates the dev server the way Vite's CLI `dev` does, plus the library route's inline settings when the options declare `library`.
 *
 * Why it exists: keeps {@link run} small and holds the one place the inline config is built. Called by {@link run} once Vite is imported.
 * No inline `root`: an inline root would win over a project config's own `root`, hiding it from the settings policy; the launcher's working directory is the package root.
 *
 * @param vite - The app's Vite module.
 * @param options - The launcher's options.
 * @returns The created, not yet listening, server.
 * @throws When the `library` option is malformed (before any server exists).
 * @example
 * const server = await createLaunchServer(vite, options)
 */
async function createLaunchServer(
  vite: ViteModule,
  options: ViteLauncherOptions,
  observerPlugins: ReturnType<
    ReturnType<typeof createViteTransformObserver>['pluginsForServer']
  >,
): Promise<ViteServer> {
  const { library } = options
  if (library !== undefined && !isViteLauncherLibraryOptions(library))
    throw new Error('The launcher was given malformed library options.')
  const {
    fsAllow,
    plugins: libraryPlugins,
    ...libraryConfig
  } = library
    ? await libraryInlineSettings(vite, library, options.root)
    : { fsAllow: undefined, plugins: [] as unknown[] }
  return vite.createServer({
    mode: options.mode,
    configFile: options.configFile,
    clearScreen: false,
    ...libraryConfig,
    // Placed after user and library redirect plugins, so the last one observes right before Vite's core `vite:import-analysis`.
    plugins: [
      ...libraryPlugins,
      ...(options.laravel
        ? [createViteOwnAddressPlugin(process.env.APP_URL)]
        : []),
      ...observerPlugins,
    ],
    server: {
      host: VITE_LOOPBACK_HOST,
      ...(options.port === undefined ? {} : { port: options.port }),
      strictPort: true,
      open: false,
      // laravel-vite-plugin turns HTTPS on for a site that Laravel Herd or Valet secured; the page of a run is opened over http.
      ...(options.laravel ? { https: false } : {}),
      ...(fsAllow === undefined ? {} : { fs: { allow: fsAllow } }),
    },
  })
}

/**
 * The owned Vite launcher: runs inside the app's package root under the run's Node, imports the app's own Vite, creates its dev server exactly as Vite's CLI `dev` does, reports the facts of the resolved config over IPC, listens only when the extension says so, and prints the URLs for the readiness check.
 *
 * Why it exists: the config is evaluated once, and the policy is judged on the config the server really uses. Spawned by {@link launchViteDevelopmentServer} with a Node IPC channel; this module runs on load and is never imported by the extension.
 * A config that logs to stdout never disturbs the IPC channel, which is separate.
 *
 * Never passes an inline `root` (the working directory is the package root), so a project config's own `root` reaches the settings policy; the host is passed inline but its resolved value is reported and judged too.
 *
 * @example
 * // node dist/viteLauncher.js '{"viteEntry":"/repo/node_modules/vite/dist/node/index.js","root":"/repo"}'
 */
/** Reads a string `version` export from the imported Vite module, returning an empty string when absent or non-string so the parent reconciles it safely. */
function readRuntimeViteVersion(vite: { version?: unknown }): string {
  return typeof vite.version === 'string' ? vite.version : ''
}

/** Maximum time a cancelled `createServer()` waits to settle and close before the launcher exits cleanly without waiting for parent SIGKILL escalation. */
const IN_FLIGHT_CREATE_SERVER_EXIT_GRACE_MS = 5_000

/**
 * Builds an idempotent shutdown controller shared across SIGTERM, IPC disconnect, refusal, and startup errors.
 * @param beforeEnd - Runs right before Vite closes, and before this process ends without one.
 */
function createShutdownController(beforeEnd: () => void) {
  let server: ViteServer | undefined
  let inCreateServer = false
  let requested = false
  let closing: Promise<void> | undefined
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  const clearGraceTimer = (): void => {
    if (graceTimer !== undefined) {
      clearTimeout(graceTimer)
      graceTimer = undefined
    }
  }
  const closeOnce = (): Promise<void> => {
    if (closing) return closing
    beforeEnd()
    if (!server) return Promise.resolve()
    const created = server
    closing = Promise.resolve()
      .then(() => created.close())
      .catch(() => undefined)
    return closing
  }
  const requestExit = (): void => {
    if (requested) return
    requested = true
    if (server) {
      void closeOnce().finally(() => process.exit(0))
      return
    }
    // Before `createServer` starts, no Vite server or plugin child exists, so exit immediately.
    if (!inCreateServer) {
      process.exit(0)
      return
    }
    beforeEnd()
    // While `createServer` is in flight, allow a brief settle window so fast plugins (e.g. workerd) close cleanly without stalling hung configs until SIGKILL.
    graceTimer = setTimeout(() => {
      beforeEnd()
      process.exit(0)
    }, IN_FLIGHT_CREATE_SERVER_EXIT_GRACE_MS)
    graceTimer.unref()
  }
  return {
    beginCreateServer(): void {
      inCreateServer = true
    },
    attachServer(created: ViteServer): void {
      inCreateServer = false
      clearGraceTimer()
      server = created
    },
    currentServer: (): ViteServer | undefined => server,
    isRequested: (): boolean => requested,
    closeOnce,
    requestExit,
  }
}

/** Sends the resolved config facts over IPC and waits for the extension's listen or refuse reply. */
async function exchangeFactsAndAwaitCommand(
  server: ViteServer,
  vite: ViteModule,
  options: ViteLauncherOptions,
  launchEnvironment: ReadonlyMap<string, string | undefined>,
  configFile: string | undefined,
  send: (report: ViteLauncherReport) => Promise<void>,
): Promise<ViteLauncherCommand> {
  const { config } = server
  const envValues = loadedEnvValues(vite, options, launchEnvironment, config)
  const factsSent = send({
    type: VITE_LAUNCHER_MESSAGES.facts,
    envValues,
    ...(options.library
      ? {
          libraryBlockers: readLibraryBlockers(
            config,
            options.library.packageName,
          ),
        }
      : {}),
    ...(options.inspectServer
      ? {
          serverRuntime: describeViteServerRuntime(
            server.environments ?? {},
            config.plugins.map(({ name }) => name),
            vite.isRunnableDevEnvironment,
          ),
        }
      : {}),
    facts: {
      viteVersion: readRuntimeViteVersion(vite),
      root: config.root,
      base: config.base,
      cacheDir: config.cacheDir,
      port: config.server.port ?? VITE_DEFAULT_PORT,
      https: Boolean(config.server.https),
      origin: config.server.origin,
      host: config.server.host,
      hmrOwnListener: hasOwnHmrListener(config.server.hmr),
      wsOwnListener: hasOwnHmrListener(config.server.ws),
      middlewareMode: Boolean(config.server.middlewareMode),
      appType: config.appType ?? 'spa',
      configFile,
    },
  })
  // An unknown shape is never trusted to mean "listen": it is treated as a refusal.
  const reply = new Promise<ViteLauncherCommand>((resolve) =>
    process.once('message', (message) =>
      resolve(
        isViteLauncherCommand(message)
          ? message
          : { type: VITE_LAUNCHER_MESSAGES.refuse },
      ),
    ),
  )
  await factsSent
  return reply
}

/**
 * Lets the extension's debugger into the process that runs the app's server code, before the server takes its first request.
 *
 * Why it exists: a run with a server stop attaches to this very process and asks a paused frame which request it serves. Called by {@link handleFactsCommand} once the extension accepted the settings, so a refused run opens no inspector. The inspector is opened here, not by a flag of the process, so no worker or child of the app inherits it. One that the project opened itself (`NODE_OPTIONS=--inspect` in its `dev` script) is used as it is: Node has only one in a thread.
 * @param server - The created dev server.
 * @param tracker - Names the request the server's code serves.
 * @returns The inspector's address, which the `listening` report hands to the extension; `undefined` when Node opened none.
 * @example
 * admitDebugger(server, tracker) // => 'ws://127.0.0.1:43210/11111111-1111-4111-8111-111111111111'
 */
function admitDebugger(
  server: ViteServer,
  tracker: ViteRequestTracker,
): string | undefined {
  if (server.httpServer) tracker.track(server.httpServer)
  proveServerSourceMaps(server.environments ?? {})
  if (inspectorUrl() === undefined) openInspector(0, VITE_LOOPBACK_HOST)
  return inspectorUrl()
}

/** Starts listening, attaches post-listen IPC command handlers, and announces the bound port. */
async function startListeningAndServe(
  server: ViteServer,
  observer: ReturnType<typeof createViteTransformObserver>,
  shutdown: ReturnType<typeof createShutdownController>,
  send: (report: ViteLauncherReport) => Promise<void>,
  inspector: string | undefined,
): Promise<void> {
  await server.listen()
  if (shutdown.isRequested()) return
  // Human output only: readiness comes from the verified `listening` report below, because a project's logLevel can silence the URLs.
  server.printUrls()
  // From now on the extension may ask when the dependency optimizer is idle, before it writes its inputs.
  process.on('message', (message) => {
    if (isViteLauncherCommand(message))
      answerListeningCommand(
        server,
        message,
        observer.verifyModuleTransform,
        send,
      )
  })
  const address = server.httpServer?.address()
  await send({
    type: VITE_LAUNCHER_MESSAGES.listening,
    port:
      typeof address === 'object' && address !== null && 'port' in address
        ? Number(address.port)
        : (server.config.server.port ?? VITE_DEFAULT_PORT),
    ...(inspector === undefined ? {} : { inspectorUrl: inspector }),
  })
}

/** Names the kind of an error of a config that never resolved by the language's own class: a name the project's code gave the error may hold a value too. @example builtInNameOf(new TypeError('x')) // => 'TypeError' */
function builtInNameOf(error: Error): string {
  const kinds = [TypeError, SyntaxError, ReferenceError, RangeError]
  return kinds.find((kind) => error instanceof kind)?.name ?? 'Error'
}

/** Sends the masked failure report, closes any active Vite server idempotently, and exits non-zero. */
async function reportFailureAndExit(
  error: unknown,
  phase: ViteLauncherPhase,
  viteModule: ViteModule | undefined,
  options: ViteLauncherOptions,
  launchEnvironment: ReadonlyMap<string, string | undefined>,
  configFile: string | undefined,
  shutdown: ReturnType<typeof createShutdownController>,
  send: (report: ViteLauncherReport) => Promise<void>,
): Promise<void> {
  const failure = error instanceof Error ? error : new Error(String(error))
  const currentServer = shutdown.currentServer()
  const envValues = loadedEnvValues(
    viteModule,
    options,
    launchEnvironment,
    currentServer?.config,
  )
  const configUnresolved = phase === 'config' && !currentServer
  const quoted = quotedErrorLine(failure, envValues, configUnresolved)
  await send({
    type: VITE_LAUNCHER_MESSAGES.failed,
    phase,
    errorName: configUnresolved ? builtInNameOf(failure) : failure.name,
    ...quoted,
    configFile: failedConfigFile(configFile, configUnresolved, options),
    envValues,
  })
  await shutdown.closeOnce()
  process.exit(1)
}

/** Exits cleanly after closing any attached Vite server when shutdown was already requested. */
async function exitIfShutdownRequested(
  shutdown: ReturnType<typeof createShutdownController>,
): Promise<boolean> {
  if (!shutdown.isRequested()) return false
  await shutdown.closeOnce()
  process.exit(0)
  return true
}

/** Sends one IPC report to the parent and resolves once flushed; never throws on closed IPC or non-serializable values. */
function sendLauncherReport(
  report: ViteLauncherReport | ProcessKeeperReport,
): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (process.send && process.connected)
        process.send(report, () => resolve())
      else resolve()
    } catch {
      resolve()
    }
  })
}

/** Handles the post-facts command (`listen` vs refusal/shutdown), closing cleanly on refusal. */
async function handleFactsCommand(
  command: ViteLauncherCommand,
  server: ViteServer,
  observer: ReturnType<typeof createViteTransformObserver>,
  shutdown: ReturnType<typeof createShutdownController>,
  send: (report: ViteLauncherReport) => Promise<void>,
  onListen: (leftFiles?: LaravelDevFileTimes) => void,
  tracker: ViteRequestTracker | undefined,
): Promise<void> {
  // Anything but an explicit listen (including an optimizer command sent too early) is a refusal.
  if (
    command.type !== VITE_LAUNCHER_MESSAGES.listen ||
    shutdown.isRequested()
  ) {
    await shutdown.closeOnce()
    process.exit(0)
    return
  }
  onListen(command.leftFiles)
  const inspector = tracker && admitDebugger(server, tracker)
  await startListeningAndServe(server, observer, shutdown, send, inspector)
}

/**
 * Makes the process ready to be debugged, for a run with a server stop: V8's baseline tier skips a confirmed breakpoint in a hot callback (Node 24), so it is turned off, and Node's requests are followed. Called by {@link run} before any code of the app runs.
 * @returns The request tracker; `undefined` for a run of page stops only, whose process stays as it was.
 * @example const requestTracker = trackerOfInspectedServer(options)
 */
function trackerOfInspectedServer(
  options: ViteLauncherOptions,
): ViteRequestTracker | undefined {
  if (!options.inspectServer) return undefined
  setFlagsFromString(V8_BASELINE_TIER_OFF_FLAG)
  return new ViteRequestTracker()
}

/** Gives what keeps the files of a dev server of the learner through the end of this process; a project that is no Laravel application has none. Called by {@link run} before the project's config runs. */
function devFilesOf({
  laravel,
  root,
}: ViteLauncherOptions): Pick<
  ForeignDevFiles,
  'holdListeners' | 'follow' | 'noteLeft' | 'beforeEnd'
> {
  const nothing = (): void => undefined
  return laravel
    ? new ForeignDevFiles(root)
    : {
        holdListeners: nothing,
        follow: nothing,
        noteLeft: nothing,
        beforeEnd: nothing,
      }
}

/**
 * Waits beside the PHP of a page that needs no Vite, and ends PHP's process group when the editor is killed. Nothing of the project is loaded.
 * Called by {@link run} for {@link ProcessKeeperOptions}.
 */
async function keepGroupOnly(): Promise<void> {
  const keptGroup = new KeptProcessGroup()
  process.on('message', (message) => keptGroup.hear(message))
  process.once('SIGTERM', () => process.exit(0))
  process.once('disconnect', () => {
    void keptGroup.end().finally(() => process.exit(0))
  })
  await sendLauncherReport({ type: VITE_LAUNCHER_MESSAGES.keeping })
}

async function run(
  options: ViteLauncherOptions | ProcessKeeperOptions,
): Promise<void> {
  if ('keepsGroupOnly' in options) return keepGroupOnly()
  // Taken before Vite or the project's config runs: a variable that appears or changes later was set by an env file or by the config, so its value is masked.
  const launchEnvironment: ReadonlyMap<string, string | undefined> = new Map(
    Object.entries(process.env),
  )
  const send = sendLauncherReport
  const requestTracker = trackerOfInspectedServer(options)
  let phase: ViteLauncherPhase = 'import'
  let configFile: string | undefined
  let viteModule: ViteModule | undefined
  const observer = createViteTransformObserver()
  const devFiles = devFilesOf(options)
  const shutdown = createShutdownController(() => devFiles.beforeEnd())
  const keptGroup = new KeptProcessGroup()
  process.on('message', (message) => keptGroup.hear(message))
  process.once('SIGTERM', shutdown.requestExit)
  // The editor is gone: the page's PHP ends first, because nobody else would end it.
  process.once('disconnect', () => {
    void keptGroup.end().finally(shutdown.requestExit)
  })
  try {
    const vite: ViteModule = await import(pathToFileURL(options.viteEntry).href)
    viteModule = vite
    observer.setViteVersion(readRuntimeViteVersion(vite))
    if (await exitIfShutdownRequested(shutdown)) return
    // Sent before the project's config runs: a launcher that dies in project code still leaves the extension the values to mask.
    await send({
      type: VITE_LAUNCHER_MESSAGES.env,
      envValues: loadedEnvValues(vite, options, launchEnvironment),
    })
    if (await exitIfShutdownRequested(shutdown)) return
    phase = 'config'
    shutdown.beginCreateServer()
    const server = await createLaunchServer(
      vite,
      options,
      observer.pluginsForServer(),
    ).finally(() => devFiles.holdListeners())
    devFiles.follow(server)
    shutdown.attachServer(server)
    if (await exitIfShutdownRequested(shutdown)) return
    configFile = server.config.configFile
      ? relative(options.root, server.config.configFile)
      : undefined
    const command = await exchangeFactsAndAwaitCommand(
      server,
      vite,
      options,
      launchEnvironment,
      configFile,
      send,
    )
    await handleFactsCommand(
      command,
      server,
      observer,
      shutdown,
      send,
      (leftFiles) => {
        phase = 'listen'
        devFiles.noteLeft(leftFiles)
      },
      requestTracker,
    )
  } catch (error) {
    if (await exitIfShutdownRequested(shutdown)) return
    await reportFailureAndExit(
      error,
      phase,
      viteModule,
      options,
      launchEnvironment,
      configFile,
      shutdown,
      send,
    )
  }
}

void run(JSON.parse(process.argv[2] ?? '{}'))
