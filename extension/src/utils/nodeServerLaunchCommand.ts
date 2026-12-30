import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { BASELINE_TIER_OFF_PRELOAD } from '../runtimeSupport/baselineTierOffPath'
import { BUN_SCRIPT_BOOTSTRAP_FILE_NAME } from '../runtimeSupport/bunScriptHold'
import { LAUNCH_INSPECTOR_OPTION } from '../runtimeSupport/constants'

import { repositoryPosixPath } from './repositoryPosixPath'
import type { ResolvedNodeServerLaunch } from './resolveNodeServerLaunch'

/** What one owned server launch is built from: the resolved folder, entry and loader, the workspace the journal names paths relative to, and the external Node a node or tsx launch runs (`launchNodeServer`'s request carries more). */
type NodeServerLaunchCommandInput = ResolvedNodeServerLaunch & {
  workspace: string
  node: { executable: string; version: string }
}

/** How the start journal names the baseline switch ({@link BASELINE_TIER_OFF_PRELOAD}) of a node or tsx launch: by its role, like Codebook's other preloads, never by its path in the extension's folder. */
const BASELINE_TIER_OFF_JOURNAL_NAME = '<baseline-tier-off>'

/** The option of a Bun launch that turns off Bun's automatic install of missing packages, so a start in a checkout without `node_modules` fails instead of fetching and running dependencies the learner never installed. */
const BUN_NO_INSTALL_OPTION = '--no-install'

/**
 * Writes a launch path as the journal names it: inside the repository as `<workspace>/<path>`.
 * @param workspace - The repository's real root.
 * @param path - A real path inside it.
 * @returns The sanitized path.
 * @example
 * journalPath('/repo', '/repo/apps/api/src/server.ts') // => '<workspace>/apps/api/src/server.ts'
 * journalPath('/repo', '/repo')                          // => '<workspace>'
 */
function journalPath(workspace: string, path: string): string {
  const inside = repositoryPosixPath(workspace, path)
  // The repository root itself reads as the bare placeholder.
  return inside === '.' ? '<workspace>' : `<workspace>/${inside}`
}

/**
 * Gives the options that load Codebook's request-context preload and then the repository's own loader, so that the loader and the code already run with the preload.
 * With ts-node both go by `--require`: an `--import` lets Node load the entry by its own ESM loader, which never asks ts-node's hook.
 * Called by {@link launchCommandOf}.
 */
function loaderArgumentsOf({
  requestContextPreload,
  loader,
}: NodeServerLaunchCommandInput): string[] {
  if (loader.kind === 'ts-node')
    return [
      ...(requestContextPreload
        ? ['--require', fileURLToPath(requestContextPreload)]
        : []),
      '--require',
      loader.path,
    ]
  return [
    ...(requestContextPreload ? ['--import', requestContextPreload] : []),
    ...(loader.kind === 'tsx' ? ['--import', loader.url] : []),
  ]
}

/** The options of {@link loaderArgumentsOf} as the start journal names them: the preload, which lies in the extension's folder, by its role, the loader by its place in the workspace. */
function journaledLoaderArgumentsOf({
  workspace,
  requestContextPreload,
  loader,
}: NodeServerLaunchCommandInput): string[] {
  const option = loader.kind === 'ts-node' ? '--require' : '--import'
  return [
    ...(requestContextPreload ? [option, '<request-context-preload>'] : []),
    ...(loader.kind === 'tsx' || loader.kind === 'ts-node'
      ? [option, journalPath(workspace, loader.path)]
      : []),
  ]
}

/**
 * Builds the program and arguments one owned server or script process runs; called by `launchNodeServer` before the spawn (`shell: false`).
 * @param launch - The resolved launch.
 * @returns
 * - node: `node --inspect-brk=127.0.0.1:0 --require <baseline switch> [declared flags and conditions] [--import <request-context preload>] [--import <tsx loader>] [<library hook> | --import <declared module>...] <entry> [scriptArgs...]`, paused before its first line; the baseline switch is {@link BASELINE_TIER_OFF_PRELOAD}, so a stop inside a callback pauses (Cycle 0168, Issue 423); it erases its own trace, so neither the entry's `process.execArgv` nor its `require.cache` nor `Module._pathCache` holds it; the process's command line keeps the path, which `launchNodeServer`'s output capture masks; any bounded `scriptArgs` follow the verified `<entry>` verbatim so Node passes them to `process.argv.slice(2)` with zero option injection
 * - Bun: `bun --no-install --preload <inspector bootstrap> <entry>`, which waits for the debugger in the bootstrap (Bun has no `--inspect-brk` for the protocol the debugger speaks)
 * @example launchCommandOf({ loader: { kind: 'bun', executable: '/Users/learner/.bun/bin/bun', version: '1.4.5', bootstrap: '/ext/dist/bunInspectorBootstrap.js' }, entry: '/repo/src/index.ts', … }) // => { program: '/Users/learner/.bun/bin/bun', args: ['--no-install', '--preload', '/ext/dist/bunInspectorBootstrap.js', '/repo/src/index.ts'] }
 */
export function launchCommandOf(launch: NodeServerLaunchCommandInput): {
  program: string
  args: string[]
} {
  if (launch.loader.kind === 'bun')
    return {
      program: launch.loader.executable,
      args: [
        BUN_NO_INSTALL_OPTION,
        '--preload',
        launch.loader.bootstrap,
        launch.entry,
        // Bounded script CLI arguments always follow the verified `<entry>` so Bun treats every token verbatim as script argv (`shell: false`).
        ...(launch.scriptArgs ?? []),
      ],
    }
  return {
    program: launch.node.executable,
    args: [
      LAUNCH_INSPECTOR_OPTION,
      // V8's baseline compiler is off before any other module loads: Node runs `--require` preloads before `--import` modules. It is a CommonJS preload and no V8 option of the command line, so a plain CommonJS entry keeps Node's synchronous start, which an `--import` would change; the switch then removes this pair from `process.execArgv`, so the application's code and the children it starts from it never see the extension's path.
      '--require',
      BASELINE_TIER_OFF_PRELOAD,
      ...(launch.nodeOptions?.flags ?? []),
      ...loaderArgumentsOf(launch),
      // The library's resolve hook loads after the tsx loader, which stays first.
      ...(launch.libraryArguments ?? []),
      // A script run with a library declares none of these (nodeScriptConfigSchema refuses the combination).
      ...(launch.nodeOptions?.imports ?? []).flatMap(({ url }) => [
        '--import',
        url,
      ]),
      launch.entry,
      // Bounded script CLI arguments always follow the verified `<entry>` so Node treats every token verbatim as script argv (`shell: false`).
      ...(launch.scriptArgs ?? []),
    ],
  }
}

/**
 * The launch facts the start journal records, with every path written relative to the workspace and raw `scriptArgs` omitted (recording only `scriptArgCount` when non-empty); called by `launchNodeServer` for `node-server.started`.
 * @param launch - The resolved launch.
 * @returns The journaled arguments (ending at `<entry>`), optional `scriptArgCount` and `nodeOptions` (the declared words), folder, loader and runtime release (`nodeVersion` for node and tsx, `bunVersion` for Bun).
 * @example journaledLaunchOf(bunLaunch) // => { args: ['--no-install', '--preload', '<inspector-bootstrap>', 'src/index.ts'], cwd: '.', loader: 'bun', bunVersion: '1.4.5' }
 */
export function journaledLaunchOf(launch: NodeServerLaunchCommandInput) {
  const cwd = journalPath(launch.workspace, launch.packageRoot)
  const entry = journalPath(launch.workspace, launch.entry)
  const scriptArgCount = launch.scriptArgs?.length ?? 0
  // Bun's executable and the bootstrap lie outside the workspace; the journal names the bootstrap by its role only and omits raw `scriptArgs`.
  if (launch.loader.kind === 'bun') {
    const bootstrapRole =
      basename(launch.loader.bootstrap) === BUN_SCRIPT_BOOTSTRAP_FILE_NAME
        ? '<script-bootstrap>'
        : '<inspector-bootstrap>'
    return {
      args: [BUN_NO_INSTALL_OPTION, '--preload', bootstrapRole, entry],
      ...(scriptArgCount > 0 ? { scriptArgCount } : {}),
      cwd,
      loader: 'bun',
      bunVersion: launch.loader.version,
    }
  }
  return {
    args: [
      LAUNCH_INSPECTOR_OPTION,
      // The journal names Codebook's own preloads by their role.
      '--require',
      BASELINE_TIER_OFF_JOURNAL_NAME,
      ...(launch.nodeOptions?.flags ?? []),
      ...journaledLoaderArgumentsOf(launch),
      ...(launch.libraryArguments ? ['--import', '<library-hook>'] : []),
      ...(launch.nodeOptions?.imports ?? []).flatMap(({ path }) => [
        '--import',
        journalPath(launch.workspace, path),
      ]),
      // Raw `scriptArgs` are intentionally omitted from the start journal to prevent leaking sensitive CLI argument values.
      entry,
    ],
    ...(scriptArgCount > 0 ? { scriptArgCount } : {}),
    ...(launch.nodeOptions ? { nodeOptions: launch.nodeOptions.words } : {}),
    cwd,
    loader:
      launch.loader.kind === 'node'
        ? 'node'
        : journalPath(launch.workspace, launch.loader.path),
    nodeVersion: launch.node.version,
  }
}
