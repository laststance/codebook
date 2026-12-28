import { realpath } from 'node:fs/promises'
import { join } from 'node:path'

import {
  LARAVEL_ADAPTER,
  LARAVEL_VITE_PLACEHOLDER_ORIGINS,
  VITE_LOOPBACK_HOST,
} from './constants'
import type {
  DevelopmentBundle,
  DevelopmentBundleRequest,
  DevelopmentServerAdapter,
  DevelopmentServerStart,
} from './developmentServerAdapter'
import type { LaravelScripts } from './laravelRunTypes'
import { assessLaravelVite } from './utils/assessLaravelVite'
import { phpSettingsVariablesOf } from './utils/buildPhpEnvironment'
import { freeLoopbackPort } from './utils/freeLoopbackPort'
import { isStaticPageScriptOfModule } from './utils/isStaticPageScriptOfModule'
import {
  HotFileKeeper,
  requireIdleHotFile,
  requireStillIdleHotFile,
} from './utils/laravelHotFile'
import { laravelRefusal } from './utils/laravelRefusal'
import { laravelServerFailure } from './utils/laravelServerFailure'
import { launchProcessKeeper } from './utils/launchProcessKeeper'
import {
  launchViteDevelopmentServer,
  type ViteLaunchVariant,
} from './utils/launchViteDevelopmentServer'
import { sealLaravelPublicStop } from './utils/sealLaravelPublicStop'
import { VITE_DEV_ADAPTER } from './viteDevAdapter'

/** The process that starts the project's Vite, and that ends PHP when the editor is killed. */
const LAUNCHER_PATH = join(__dirname, 'viteLauncher.js')

/**
 * Says what is different about the Vite of a Laravel page.
 * laravel-vite-plugin refuses to serve where `CI` is set, reads the page's address from `APP_URL`, and its companions start `php artisan`, which needs the learner's settings of PHP.
 * Called by {@link startWithVite}.
 */
function laravelVite(
  origin: string,
  hotFile: HotFileKeeper,
  packageRoot: string,
  repositoryRoot: string,
): ViteLaunchVariant {
  return {
    environment: ({ CI: _refusedByThePlugin, ...common }) => ({
      ...common,
      ...phpSettingsVariablesOf(process.env),
      APP_URL: origin,
    }),
    launcherOptions: { laravel: true, repositoryRoot },
    allowedOrigins: LARAVEL_VITE_PLACEHOLDER_ORIGINS,
    // The config takes its time, and the plugin writes over the file of a server that was started meanwhile.
    beforeListen: () => requireStillIdleHotFile(packageRoot),
    afterClose: (): Promise<void> => hotFile.settle(),
  }
}

/** Starts the project's own Vite for the scripts of the page. Called by the adapter's `start`. */
async function startWithVite(
  request: DevelopmentServerStart,
  origin: string,
): ReturnType<DevelopmentServerAdapter['start']> {
  const { workspace, node, signal, vitePackage, devServer } = request
  const repositoryRoot = vitePackage?.repositoryRoot ?? workspace
  const vite = await assessLaravelVite(
    {
      packageRoot: workspace,
      repositoryRoot,
      isRoot: vitePackage?.isRoot ?? true,
    },
    { node, signal, devServer },
  )
  if ('gap' in vite)
    throw laravelRefusal(
      'vite-missing',
      `Codebook can no longer start the Vite dev server of this application: ${vite.gap}`,
    )
  const packageRoot = await realpath(workspace)
  await requireIdleHotFile(packageRoot)
  signal.throwIfAborted()
  const hotFile = new HotFileKeeper(packageRoot)
  const started = await launchViteDevelopmentServer(
    request,
    vite.workspace,
    LAUNCHER_PATH,
    undefined,
    laravelVite(origin, hotFile, packageRoot, repositoryRoot),
  )
  await hotFile.takeOwn(`http://${VITE_LOOPBACK_HOST}:${started.port}`)
  return { ...started, page: { origin } }
}

/** Starts no server of its own, since PHP serves everything, but the process that ends PHP when the editor is killed. Called by the adapter's `start`. */
async function startWithoutVite(
  request: DevelopmentServerStart,
  origin: string,
): ReturnType<DevelopmentServerAdapter['start']> {
  return {
    app: await launchProcessKeeper(request, LAUNCHER_PATH),
    port: Number(new URL(origin).port),
    page: { origin },
  }
}

/**
 * Makes js-debug find the files behind the page's scripts: those of Vite from the application's folder, those of PHP from its web root.
 * @example debugFieldsOf('/repo', { from: 'public', publicStopFiles: [] }).webRoot // => '/repo/public'
 */
function debugFieldsOf(
  folder: string,
  { from, publicStopFiles }: LaravelScripts,
): ReturnType<DevelopmentServerAdapter['browserDebugFields']> {
  if (from === 'public')
    return {
      webRoot: join(folder, 'public'),
      sourceMaps: true,
      perScriptSourcemaps: 'yes',
      // webpack names a file from the project's folder, which js-debug would take for the web root.
      sourceMapPathOverrides: {
        'webpack:///./*': `${folder}/*`,
        'webpack://?:*/./*': `${folder}/*`,
        'webpack://?:*/*': `${folder}/*`,
      },
    }
  const fields = VITE_DEV_ADAPTER.browserDebugFields(folder)
  return {
    ...fields,
    pathMapping: {
      ...fields.pathMapping,
      // PHP serves these from its web root, beside the modules of Vite.
      ...Object.fromEntries(
        publicStopFiles.map((path) => [
          path.slice('public'.length),
          join(folder, path),
        ]),
      ),
    },
  }
}

/**
 * Makes the development server behind a page that Laravel serves: the project's own Vite, whose modules the page loads by the address in `public/hot`, or nothing beside PHP for a page whose scripts stand in `public/`.
 *
 * Why it exists: the page's code is sealed, bound and hit as in every browser run, but the page itself comes from PHP. So the start answers `page.origin` for the page and `port` for its modules. PHP is not started here: its debugger belongs to the run's pauses ({@link createLaravelServer}). What an application lacks was refused by the plan, before the learner was asked, so `assertWorkspace` has nothing left to say.
 * Called once for each run ({@link createLaravelRunParts}) and each setup of a saved session ({@link planLaravelSetupPage}).
 * @param scriptsOf - Gives what the plan chose; asked from the start on.
 * @returns The adapter. The run hands the application's folder over as `vitePackage` ({@link resolveLaravelPackage}).
 * @example createLaravelAdapter(() => plan.scripts).name // => 'laravel-dev'
 */
export function createLaravelAdapter(
  scriptsOf: () => LaravelScripts,
): DevelopmentServerAdapter {
  /** Where PHP serves the page, from the start on. */
  let pageOrigin = ''
  /** The addresses at which PHP serves a sealed script. */
  const servedByPhp = new Set<string>()

  /** Seals a stop in a script that PHP serves. */
  const sealInPublic = async (
    {
      workspace,
      vitePackage,
      source,
      citationEndLine,
      signal,
    }: DevelopmentBundleRequest,
    path: string,
  ): Promise<DevelopmentBundle> => {
    const sealed = await sealLaravelPublicStop({
      packageRoot: await realpath(vitePackage?.packageRoot ?? workspace),
      path,
      source,
      citationEndLine,
      origin: pageOrigin,
      signal,
      refuse: (_reason, message) =>
        laravelServerFailure(
          'script-changed',
          `A script of the page changed after Codebook had read it. ${message}`,
          { path: source.path },
        ),
    })
    servedByPhp.add(sealed.bundle.scriptUrl)
    return sealed
  }

  return {
    ...VITE_DEV_ADAPTER,
    name: LARAVEL_ADAPTER,
    assertWorkspace: async (): Promise<void> => undefined,
    async start(request) {
      pageOrigin = `http://localhost:${await freeLoopbackPort()}`
      return scriptsOf().from === 'dev-server'
        ? startWithVite(request, pageOrigin)
        : startWithoutVite(request, pageOrigin)
    },
    waitForServerSettled: async (app, timeoutMs, signal): Promise<void> => {
      // Files have nothing to settle, and a launcher without a Vite would never answer.
      if (scriptsOf().from === 'dev-server')
        await VITE_DEV_ADAPTER.waitForServerSettled(app, timeoutMs, signal)
    },
    async readBundle(request) {
      const { source, vitePackage } = request
      const { from, publicStopFiles } = scriptsOf()
      const path = vitePackage?.toPackageRelative(source.path) ?? source.path
      return from === 'public' || publicStopFiles.includes(path)
        ? sealInPublic(request, path)
        : VITE_DEV_ADAPTER.readBundle(request)
    },
    browserDebugFields: (workspace) => debugFieldsOf(workspace, scriptsOf()),
    isScriptOfModule: (sealedUrl, announcedUrl) =>
      servedByPhp.has(sealedUrl)
        ? isStaticPageScriptOfModule(sealedUrl, announcedUrl)
        : VITE_DEV_ADAPTER.isScriptOfModule(sealedUrl, announcedUrl),
  }
}

/** The adapter of `adapter: "laravel-dev"` as {@link developmentServerAdapterOf} lists it: its name, for whoever plans the page. A page is started by an adapter of its own plan. */
export const LARAVEL_DEV_ADAPTER: DevelopmentServerAdapter =
  createLaravelAdapter(() => {
    throw new Error(
      'A page of a Laravel application is planned before it starts.',
    )
  })
