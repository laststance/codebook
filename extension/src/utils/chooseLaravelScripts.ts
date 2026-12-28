import { join } from 'node:path'

import {
  LARAVEL_HOT_FILE,
  LARAVEL_MIX_PACKAGE,
  LARAVEL_VITE_PLUGIN_PACKAGE,
} from '../constants'
import type { HotFileState, LaravelScripts } from '../laravelRunTypes'
import type { LaravelConfiguration } from '../repositoryConfigSchemas'

import { assessLaravelVite } from './assessLaravelVite'
import { type ConfiguredStop, configuredStops } from './configuredStops'
import { findViteConfigFileName } from './findViteConfigFileName'
import { hasLaravelBuild } from './hasLaravelBuild'
import { hasLaravelVitePlugin } from './hasLaravelVitePlugin'
import { isFile } from './isFile'
import { lookAtHotFile, requireIdleHotFile } from './laravelHotFile'
import { laravelRefusal } from './laravelRefusal'
import { manifestDeclaresPackage } from './manifestDeclaresPackage'
import { readLaravelManifest } from './readLaravelManifest'
import type { ResolvedPackage } from './resolveNextPackage'
import { isServedByPhp, sealLaravelPublicStop } from './sealLaravelPublicStop'
import { usesLaravelVite } from './usesLaravelVite'

/** What the choice is made from. */
type ScriptChoiceInput = {
  /** The application, with its real folder as `packageRoot`. */
  application: Omit<ResolvedPackage, 'packageRoot'> & { packageRoot: string }
  /** The declaration; none for the server of a saved session, which pauses nowhere. */
  configuration?: LaravelConfiguration
  /** Where each citation of the article ends, by the stops' `anchorIndex`. */
  citations?: readonly { endLine: number }[]
  /** The run's Node, which starts Vite. */
  node: string
  signal: AbortSignal
}

/** Where the scripts come from, what stood in `public/hot`, and what the learner hears at the start. */
type ScriptChoice = {
  scripts: LaravelScripts
  hotFile: HotFileState
  notes: string[]
}

/** Lists the stops of the page, each with its file below the application's folder. A stop outside it was refused before. */
function pageStopsOf({
  application,
  configuration,
}: ScriptChoiceInput): { stop: ConfiguredStop; path: string }[] {
  if (!configuration) return []
  return configuredStops(configuration)
    .filter(({ participant }) => participant === 'browser')
    .map((stop) => ({
      stop,
      path: application.toPackageRelative(stop.source.path) ?? stop.source.path,
    }))
}

/** Checks that the code of a page's stop stands in a file that PHP serves. @throws `LARAVEL_REFUSED` with `stop-file` or `stop-line`. */
async function requireServedCode(
  { application, citations, signal }: ScriptChoiceInput,
  { stop, path }: { stop: ConfiguredStop; path: string },
): Promise<void> {
  await sealLaravelPublicStop({
    packageRoot: application.packageRoot,
    path,
    source: stop.source,
    citationEndLine: citations?.[stop.anchorIndex]?.endLine ?? stop.source.line,
    origin: 'http://localhost',
    signal,
    refuse: (reason, message) =>
      laravelRefusal(reason, message, { path: stop.source.path }),
  })
}

/** Lists what a run without its own Vite takes from `public/`. */
async function publicScripts(
  input: ScriptChoiceInput,
): Promise<LaravelScripts> {
  const stops = pageStopsOf(input)
  for (const stop of stops) await requireServedCode(input, stop)
  return {
    from: 'public',
    publicStopFiles: stops
      .map(({ path }) => path)
      .filter((path) => isServedByPhp(path)),
  }
}

/** Refuses a dead address in `public/hot`: `@vite` and Laravel Mix's `mix()` would send the page there for its scripts. */
function refuseLeftHotFile(hotFile: HotFileState): void {
  if (hotFile.kind === 'left')
    throw laravelRefusal(
      'hot-file-left',
      `\`${LARAVEL_HOT_FILE}\` names a dev server that does not answer any more, and Laravel would send the page there for its scripts. Delete that file, then start again.`,
      { path: LARAVEL_HOT_FILE },
    )
}

/** What a project tells Laravel Mix to build; it stands in the application's folder also where the package stands above it. */
const MIX_CONFIGS = ['webpack.mix.js', 'webpack.mix.cjs', 'webpack.mix.mjs']

/** Tells whether the project takes its scripts from Laravel Mix. */
async function usesLaravelMix(folder: string): Promise<boolean> {
  const configs = await Promise.all(
    MIX_CONFIGS.map((name) => isFile(join(folder, name))),
  )
  return (
    configs.includes(true) ||
    manifestDeclaresPackage(
      await readLaravelManifest(folder),
      LARAVEL_MIX_PACKAGE,
    )
  )
}

/** A dev server as the refusal of a built page names it, and how the learner stops it. */
type OwnDevServer = { name: string; stop: string }

/** The project's own Vite, which laravel-vite-plugin writes into `public/hot`. */
const VITE_SERVER: OwnDevServer = {
  name: 'Vite dev server',
  stop: '`composer dev` or `npm run dev`',
}

/** Laravel Mix with hot reloading (`mix watch --hot`), which keeps the same file. */
const MIX_SERVER: OwnDevServer = {
  name: 'dev server of Laravel Mix',
  stop: '`npm run hot`',
}

/** Refuses a running dev server where the chat asked for the built scripts: Laravel would take those of the server. */
function refuseServerBesideBuild(
  { configuration }: ScriptChoiceInput,
  hotFile: HotFileState,
  { name, stop }: OwnDevServer,
): void {
  if (configuration?.assets !== 'built' || hotFile.kind !== 'in-use') return
  throw laravelRefusal(
    'dev-server-running',
    `A ${name} runs for this project at ${hotFile.address} (\`${LARAVEL_HOT_FILE}\`), so Laravel takes the scripts of the page from it and not from the built assets. Stop it (Ctrl+C where ${stop} runs), then start again.`,
    { address: hotFile.address },
  )
}

/** The choice for an application that uses no Vite: nothing is said about one. */
async function withoutVite(input: ScriptChoiceInput): Promise<ScriptChoice> {
  const { packageRoot } = input.application
  const hotFile: HotFileState = (await usesLaravelMix(packageRoot))
    ? await lookAtHotFile(packageRoot)
    : { kind: 'absent' }
  refuseServerBesideBuild(input, hotFile, MIX_SERVER)
  refuseLeftHotFile(hotFile)
  return { scripts: await publicScripts(input), hotFile, notes: [] }
}

/** The choice for a chat that asked for the built scripts. */
async function withBuiltAssets(
  input: ScriptChoiceInput,
): Promise<ScriptChoice> {
  const { packageRoot, packageRootRelative } = input.application
  if (!(await hasLaravelBuild(packageRoot, input.signal)))
    throw laravelRefusal(
      'assets-missing',
      `assets is "built", and "${packageRootRelative}" has no built assets (\`public/build/manifest.json\`). Run \`npm run build\` in that folder, or leave assets out, then start again.`,
      { packageRoot: packageRootRelative },
    )
  const hotFile = await lookAtHotFile(packageRoot)
  refuseServerBesideBuild(input, hotFile, VITE_SERVER)
  refuseLeftHotFile(hotFile)
  return { scripts: await publicScripts(input), hotFile, notes: [] }
}

/** Says at the start what stands in for the dev server that Codebook cannot start. */
async function noteOfGap(
  gap: string,
  hotFile: HotFileState,
  { application, signal }: ScriptChoiceInput,
): Promise<string> {
  const instead =
    hotFile.kind === 'in-use'
      ? `the page takes its scripts from the dev server that runs at ${hotFile.address}`
      : (await hasLaravelBuild(application.packageRoot, signal))
        ? 'the page runs with the assets that were built last'
        : 'a page that uses `@vite` fails until the assets are built (`npm install`, `npm run build`)'
  return `Codebook does not start the Vite dev server of this project, so ${instead}. In detail: ${gap}`
}

/** The choice for a Vite that Codebook cannot start: only a stop in a script that nobody else serves needs it. */
async function withoutOwnVite(
  input: ScriptChoiceInput,
  gap: string,
): Promise<ScriptChoice> {
  const { packageRoot, packageRootRelative } = input.application
  const hotFile = await lookAtHotFile(packageRoot)
  refuseLeftHotFile(hotFile)
  const viteMissing = (why: string) =>
    laravelRefusal(
      'vite-missing',
      `A stop of the page needs the Vite dev server of "${packageRootRelative}", and Codebook cannot start it: ${gap}${why}`,
      { packageRoot: packageRootRelative },
    )
  const isBuiltOnly = pageStopsOf(input).some(
    ({ path }) => !isServedByPhp(path),
  )
  // The scripts of a dev server that somebody else started are not files that can be judged now.
  if (isBuiltOnly && hotFile.kind === 'in-use') throw viteMissing('')
  if (isBuiltOnly && !(await hasLaravelBuild(packageRoot, input.signal)))
    throw viteMissing('')
  return {
    scripts: await publicScripts(input),
    hotFile,
    notes: [await noteOfGap(gap, hotFile, input)],
  }
}

/** The choice for a Vite that the run starts: the hot file is the run's from then on. */
async function withDevServer(input: ScriptChoiceInput): Promise<ScriptChoice> {
  const hotFile = await requireIdleHotFile(input.application.packageRoot)
  const inPublic = pageStopsOf(input).filter(({ path }) => isServedByPhp(path))
  for (const stop of inPublic) await requireServedCode(input, stop)
  return {
    scripts: {
      from: 'dev-server',
      publicStopFiles: inPublic.map(({ path }) => path),
    },
    hotFile,
    notes:
      hotFile.kind === 'left'
        ? [
            '`public/hot` names a Vite dev server that does not answer any more. The run replaces it, and it is gone afterwards, as after every dev server that ends by itself.',
          ]
        : [],
  }
}

/** Says why the project's Vite is not started: its own gap, or that nothing shows the plugin without which Laravel would not find it. Nothing for one that can be started. */
async function gapOfVite({
  application,
  configuration,
  node,
  signal,
}: ScriptChoiceInput): Promise<string | undefined> {
  const vite = await assessLaravelVite(application, {
    node,
    signal,
    devServer: configuration?.devServer,
  })
  if ('gap' in vite) return vite.gap
  if (await hasLaravelVitePlugin(application)) return undefined
  const config = findViteConfigFileName(application.packageRoot, undefined)
  return `\`${config}\` does not name ${LARAVEL_VITE_PLUGIN_PACKAGE}, and the plugin is not installed for this application, so Codebook cannot tell whether that Vite would write \`${LARAVEL_HOT_FILE}\`, by which Laravel finds it.`
}

/**
 * Chooses where the page's scripts come from: the project's own Vite dev server, or the files below `public/` that PHP serves.
 *
 * Why it exists: Laravel applications have plain pages, Livewire, Laravel Mix, built assets, or no page of their own but an API's, and none of them needs a Vite. One is started where the project uses it and Codebook can start it; it is asked for only where a stop of the page cannot be shown without it. Everything that this run cannot show is refused here, before the learner is asked.
 * Called by {@link planLaravelRun}. It reads files, asks Node for its version and the address in `public/hot` once; nothing of the project runs.
 *
 * @param input - The application, the declaration, the run's Node and its signal.
 * @returns The choice, with the state of `public/hot` and the notes for the start; there are none for an application without a Vite.
 * @throws `LARAVEL_REFUSED`: `vite-missing`, `assets-missing`, `dev-server-running`, `hot-file-left`, `web-root`, `stop-file` or `stop-line`.
 * @example (await chooseLaravelScripts({ application, configuration, node, signal })).scripts.from // => 'public' for a project whose pages use no `@vite`
 */
export async function chooseLaravelScripts(
  input: ScriptChoiceInput,
): Promise<ScriptChoice> {
  const usesVite = await usesLaravelVite(input.application.packageRoot, {
    signal: input.signal,
  })
  if (!usesVite) return withoutVite(input)
  if (input.configuration?.assets === 'built') return withBuiltAssets(input)
  const gap = await gapOfVite(input)
  return gap === undefined ? withDevServer(input) : withoutOwnVite(input, gap)
}
