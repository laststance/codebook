import {
  START_OPTIONS_API,
  VITE_OTHER_MAJORS_REASON,
  VITE_SUPPORTED_MAJORS,
} from '../constants'

import { majorRange } from './majorRange'

/** The Yarn Plug-n-Play refusal sentence, shared by the start and `codebook_status`. */
export const VITE_PNP_MESSAGE =
  'Yarn Plug-n-Play without node_modules is not supported: vite cannot be resolved from the package root. Use node_modules (nodeLinker: node-modules).'

/** The sentence for a workspace that has no resolvable `vite` package and no Next. */
export const VITE_NOT_INSTALLED_MESSAGE =
  'Install the workspace dependencies, including vite, before using vite-dev (the vite package does not resolve from the package root).'

/** The sentence for a `vp dev` workspace that has no resolvable `vite-plus` or `vite`-aliased `@voidzero-dev/vite-plus-core` package and no Next. */
export const VITE_PLUS_NOT_INSTALLED_MESSAGE =
  'Install the workspace dependencies, including vite-plus (or vite aliased to @voidzero-dev/vite-plus-core), before using vite-dev with vp dev.'

/** The sentence for a `vite-plus`-only repository root (without direct `vite`) that lacks a root `index.html`. */
export const VITE_PLUS_ROOT_NEEDS_INDEX_HTML_MESSAGE =
  'The repository root declares vite-plus without vite, but has no index.html. Declare packageRoot for the nested Vite app folder, or add index.html at the root.'

/** The sentence for a nested app whose nearest `node_modules/vite` resolves outside the repository or is a link that cannot be followed (decision D7); it names no path. */
export const VITE_OUTSIDE_REPOSITORY_MESSAGE =
  "Vite for this app resolves outside the repository or its link is broken; install the package's dependencies inside the repository, then start again."

/** The sentence for a nested app whose nearest `node_modules/vite` (or `node_modules/vite-plus`) is not a usable Vite package: another package name, an unreadable manifest or an import entry that leaves the repository. */
export const VITE_NOT_VITE_MESSAGE =
  "The nearest Vite package for this app is not a usable vite or @voidzero-dev/vite-plus-core package inside the repository (its package.json names another package or cannot be read, or its entry is missing); reinstall the package's dependencies inside the repository, then start again."

/** The sentence for a workspace that has Next and no `vite` package. */
export const VITE_ADAPTER_MISROUTE_MESSAGE =
  'vite-dev was chosen, but this workspace has Next and no vite package: use adapter "next-dev-webpack".'

/** The sentence `codebook_status` gives for a Next-only workspace: at status time nobody chose `vite-dev`, so it says what is available instead of what was chosen. */
export const VITE_NOT_AVAILABLE_FOR_NEXT_MESSAGE =
  'This workspace has Next and no vite package, so vite-dev is not available here; use next-dev-webpack.'

/** The sentence for an `engines.node` check that needs the configured Node executable and has none. */
export const VITE_NODE_NOT_CONFIGURED_MESSAGE =
  'The Vite engines.node check needs the configured Node executable (codebook.nodeExecutable).'

/**
 * The sentence for an `engines.node` check whose configured Node executable is set but cannot run, so it is never mistaken for one that is not set.
 * @param cause - What running the executable reported.
 * @returns The sentence, naming the cause and the setting to fix.
 * @example
 * viteNodeUnrunnableMessage('spawn /opt/node ENOENT') // => 'The configured Node executable (codebook.nodeExecutable) could not be run for the Vite engines.node check: spawn /opt/node ENOENT. Point the setting at a Node that runs.'
 */
export function viteNodeUnrunnableMessage(cause: string): string {
  return `The configured Node executable (codebook.nodeExecutable) could not be run for the Vite engines.node check: ${cause}. Point the setting at a Node that runs.`
}

/**
 * The sentence for a Vite whose major is not supported.
 * @param version - The found Vite version.
 * @returns The refusal sentence, naming the found version, the supported majors and why no other one is.
 * @example
 * viteMajorMessage('3.2.11') // => 'Vite 3.2.11 is installed; Codebook supports Vite 4 to 8: the source maps of Vite 3 and older …'
 */
export function viteMajorMessage(version: string): string {
  return `Vite ${version} is installed; Codebook supports Vite ${majorRange(VITE_SUPPORTED_MAJORS)}: ${VITE_OTHER_MAJORS_REASON}.`
}

/**
 * The sentence for a Vite whose `engines.node` excludes the run's Node.
 * @param version - The found Vite version.
 * @param range - Vite's `engines.node` range.
 * @param nodeVersion - The run's Node version.
 * @returns The refusal sentence with the fix.
 * @example
 * viteEnginesMessage('8.3.5', '^20.19.0 || >=22.12.0', 'v18.0.0') // => 'Vite 8.3.5 requires Node ^20.19.0 || >=22.12.0, but Codebook runs Node v18.0.0 …'
 */
export function viteEnginesMessage(
  version: string,
  range: string,
  nodeVersion: string,
): string {
  return `Vite ${version} requires Node ${range}, but Codebook runs Node ${nodeVersion} (the Node Executable setting; a .nvmrc or .node-version is not honored). Set codebook.nodeExecutable to a Node in that range.`
}

/**
 * The sentence for a Vite whose `engines.node` range uses syntax Codebook does not read, so it cannot tell whether the run's Node is inside it.
 * @param version - The found Vite version.
 * @param range - Vite's `engines.node` text, named as unknown.
 * @param nodeVersion - The run's Node version.
 * @returns The refusal sentence naming the range.
 * @example
 * viteEnginesUnknownMessage('8.3.5', '>=18 <=bad', 'v24.22.1') // => 'Vite 8.3.5 declares the Node range ">=18 <=bad", which Codebook does not know how to read …'
 */
export function viteEnginesUnknownMessage(
  version: string,
  range: string,
  nodeVersion: string,
): string {
  return `Vite ${version} declares the Node range ${JSON.stringify(range)}, which Codebook does not know how to read, so it cannot confirm that Node ${nodeVersion} (the Node Executable setting) is inside it. Reinstall a supported Vite (${majorRange(VITE_SUPPORTED_MAJORS)}) so its package.json carries a standard engines.node range.`
}

/**
 * The sentence for a run whose Node version text cannot be read as a version, so it cannot be placed in Vite's `engines.node` range.
 * @param version - The found Vite version.
 * @param range - Vite's `engines.node` range.
 * @param nodeVersion - The text the configured Node reported.
 * @returns The refusal sentence naming the reported text.
 * @example
 * viteNodeVersionUnknownMessage('8.3.5', '>=20', 'node-latest') // => 'Vite 8.3.5 requires Node >=20, but the configured Node reported "node-latest" …'
 */
export function viteNodeVersionUnknownMessage(
  version: string,
  range: string,
  nodeVersion: string,
): string {
  return `Vite ${version} requires Node ${range}, but the configured Node (the Node Executable setting) reported ${JSON.stringify(nodeVersion)}, which Codebook cannot read as a version, so it cannot confirm that Node is inside that range. Set codebook.nodeExecutable to a Node executable that prints a version such as v24.22.1.`
}

/** The sentence for a missing `dev` script. */
export const VITE_NO_DEV_SCRIPT_MESSAGE =
  'package.json has no dev script. Codebook starts Vite as the dev script does and accepts a script such as "vite", "vite dev" or "vp dev".'

/** The sentence for a `devServer.command` beside a `dev` script Codebook starts by itself. */
export const VITE_COMMAND_NOT_NEEDED_MESSAGE =
  "devServer.command is declared, but Codebook starts this app from its own dev script. Leave command out, so the run follows the project's script (devServer.env can stay)."

/** The sentence for a `predev` script. */
export const VITE_PREDEV_MESSAGE =
  "package.json has a predev script: Codebook starts Vite directly and would skip it, so its start would differ from the project's own."

/**
 * The sentence for a `package.json` that cannot be read as the workspace's manifest, never quoting its contents.
 * @param reason - Why it could not be read, such as `is not valid JSON`.
 * @returns The refusal sentence naming `package.json`.
 * @example
 * viteManifestUnreadableMessage('is not valid JSON') // => 'package.json could not be read: it is not valid JSON. Fix it so Codebook can read the dev script.'
 */
export function viteManifestUnreadableMessage(reason: string): string {
  return `package.json could not be read: it ${reason}. Fix it so Codebook can read the dev script.`
}

/**
 * The sentence for a `dev` script outside the grammar, naming every refused element.
 * @param refused - The refused elements `parseViteDevScript` listed (grammar words only, never values).
 * @returns The refusal sentence with the accepted forms.
 * @example
 * viteScriptMessage(['the operator &&']) // => 'The dev script is outside what Codebook starts: the operator &&. Accepted: …'
 */
export function viteScriptMessage(refused: readonly string[]): string {
  return `The dev script is outside what Codebook starts: ${refused.join('; ')}. Accepted: [<statement> && ...] [NAME=value ...] (vite [dev|serve] | vp dev) [--host] [--open] [--port N] [--mode M] [--config F] (--config a file inside the package root). When the script only wraps that start, declare the one command in it that starts Vite as devServer.command (API ${START_OPTIONS_API}), such as "vite".`
}
