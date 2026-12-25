import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'

import { z } from 'zod'

import { VITE_PLUS_PACKAGE_NAME, VITE_SUPPORTED_MAJORS } from '../constants'
import type { DevServerDeclaration } from '../devServerDeclarationSchema'
import type { ErrorCode } from '../errors'

import type { ViteNotFoundReason } from './findViteInsideRepository'
import { hasNextExecutable } from './hasNextExecutable'
import { isMissingEntryError } from './isMissingEntryError'
import { manifestDeclaresPackage } from './manifestDeclaresPackage'
import {
  isVitePlusDevCommand,
  parseViteDevScript,
  type ViteDevScript,
} from './parseViteDevScript'
import { readWikiRegularFile } from './readWikiRegularFile'
import { isFolderOrInside } from './resolveNextPackage'
import {
  resolveViteInstallation,
  type ViteInstallation,
} from './resolveViteInstallation'
import {
  isReadableNodeRange,
  isReadableNodeVersion,
  satisfiesNodeRange,
} from './satisfiesNodeRange'
import { isViteAppManifest } from './viteAppManifest'
import {
  VITE_ADAPTER_MISROUTE_MESSAGE,
  VITE_COMMAND_NOT_NEEDED_MESSAGE,
  VITE_NODE_NOT_CONFIGURED_MESSAGE,
  VITE_NO_DEV_SCRIPT_MESSAGE,
  VITE_NOT_AVAILABLE_FOR_NEXT_MESSAGE,
  VITE_NOT_INSTALLED_MESSAGE,
  VITE_NOT_VITE_MESSAGE,
  VITE_OUTSIDE_REPOSITORY_MESSAGE,
  VITE_PLUS_NOT_INSTALLED_MESSAGE,
  VITE_PLUS_ROOT_NEEDS_INDEX_HTML_MESSAGE,
  VITE_PNP_MESSAGE,
  VITE_PREDEV_MESSAGE,
  viteEnginesMessage,
  viteEnginesUnknownMessage,
  viteMajorMessage,
  viteManifestUnreadableMessage,
  viteNodeUnrunnableMessage,
  viteNodeVersionUnknownMessage,
  viteScriptMessage,
} from './viteWorkspaceMessages'

/** Same 1 MiB cap used across repository package manifests so FIFOs or oversized files cannot block workspace readiness. */
const PACKAGE_MANIFEST_LIMIT_BYTES = 1_048_576

const scriptsSchema = z.object({
  scripts: z.record(z.string(), z.unknown()).optional(),
})

/** The `dev` script state of a Vite workspace. */
export type ViteDevScriptReadiness =
  | {
      form: 'accepted'
      /** How many statements stand before the last `&&` and are skipped; absent for a script that is the start alone. */
      skippedStatements?: number
    }
  | { form: 'refused'; refused: string[] }
  | { form: 'absent' }

/** One reason a workspace cannot start on `vite-dev`, with the code a start refuses with. */
type ViteWorkspaceGap = {
  code: Extract<
    ErrorCode,
    'ADAPTER_MISROUTE' | 'VITE_UNSUPPORTED' | 'PREREQUISITE_MISSING'
  >
  message: string
  /** The sentence `codebook_status` reports instead of {@link ViteWorkspaceGap.message}, when the start's wording presumes a choice nobody made at status time. */
  statusMessage?: string
  /** Set for the `dev` script's own gap: a declared `devServer.command` stands in for that script and lifts it ({@link startableWithOf}). */
  liftedByCommand?: true
}

/** At least one gap: a reading with a gap always has a first one to refuse with. */
type NonEmptyGaps = [ViteWorkspaceGap, ...ViteWorkspaceGap[]]

/** What looking at a workspace for `vite-dev` found, apart from the gaps. */
type ViteWorkspaceFacts = {
  /** The Vite package, when it resolves from the workspace root. */
  installation?: ViteInstallation
  yarnPnp: boolean
  supported?: boolean
  /** The run's Node version, when it was read. */
  nodeVersion?: string
  nodeSatisfiesEngines?: boolean
  devScript?: ViteDevScriptReadiness
  /** The accepted `dev` script. */
  script?: ViteDevScript
}

/**
 * What looking at a workspace for `vite-dev` found: either no gap, with the Vite installation and the accepted script present, or at least one gap, in the order a start refuses them (only the first when `firstGapOnly`).
 *
 * Typed as a union so a caller that finds no gap reads `installation` and `script` without a fallback branch.
 */
type ViteWorkspaceReading = ViteWorkspaceFacts &
  (
    | {
        ready: true
        gaps: []
        installation: ViteInstallation
        script: ViteDevScript
      }
    | { ready: false; gaps: NonEmptyGaps }
  )

/** Reads `<workspace>/package.json` as bounded regular-file UTF-8 text inside `repositoryRoot ?? workspace`. */
async function readContainedManifestText(
  workspace: string,
  repositoryRoot: string | undefined,
): Promise<
  { state: 'missing' } | { state: 'text'; text: string } | { problem: string }
> {
  const manifestPath = join(workspace, 'package.json')
  const exists = await lstat(manifestPath).then(
    () => 'present' as const,
    (error: unknown) =>
      isMissingEntryError(error)
        ? ('missing' as const)
        : ('unreadable' as const),
  )
  if (exists === 'missing') return { state: 'missing' }
  if (exists === 'unreadable')
    return { problem: viteManifestUnreadableMessage('cannot be read') }
  const canonicalRoot = await realpath(repositoryRoot ?? workspace).catch(
    () => undefined,
  )
  const realManifest = await realpath(manifestPath).catch(() => undefined)
  if (
    canonicalRoot === undefined ||
    realManifest === undefined ||
    !isFolderOrInside(canonicalRoot, realManifest)
  )
    return {
      problem: viteManifestUnreadableMessage(
        'resolves outside the repository or cannot be followed',
      ),
    }
  const regular = await readWikiRegularFile(
    realManifest,
    undefined,
    PACKAGE_MANIFEST_LIMIT_BYTES,
  )
  return regular
    ? { state: 'text', text: regular.bytes.toString('utf8') }
    : {
        problem: viteManifestUnreadableMessage(
          'is not a readable regular file',
        ),
      }
}

/**
 * Reads the manifest's scripts once via a bounded, regular-file, repository-contained read, so every later check judges the same reading and FIFOs or external symlinks cannot block or steer `preferVitePlus`.
 *
 * Why it exists: an unreadable `package.json` must be reported by name without ever quoting its contents. Called first by {@link readViteWorkspaceGaps}.
 *
 * @param workspace - The package root.
 * @param repositoryRoot - Opened repository root for containment; defaults to `workspace`.
 * @returns The scripts and raw parsed manifest; the refusal sentence when the file cannot be read, is not valid JSON, or has no valid scripts; empty scripts when there is no file.
 * @example
 * await readPackageScripts('/repo') // => { scripts: { dev: 'vite' }, rawManifest: { ... } }
 */
async function readPackageScripts(
  workspace: string,
  repositoryRoot?: string,
): Promise<
  | { scripts: Record<string, unknown>; rawManifest: unknown }
  | { problem: string }
> {
  const file = await readContainedManifestText(workspace, repositoryRoot)
  if ('problem' in file) return file
  if (file.state === 'missing') return { scripts: {}, rawManifest: undefined }
  try {
    const rawManifest: unknown = JSON.parse(file.text)
    return {
      scripts: scriptsSchema.parse(rawManifest).scripts ?? {},
      rawManifest,
    }
  } catch (error) {
    return {
      problem: viteManifestUnreadableMessage(
        error instanceof SyntaxError
          ? 'is not valid JSON'
          : 'has no valid scripts',
      ),
    }
  }
}

/** The manifest read by {@link readPackageScripts}. */
type PackageManifestReading = Awaited<ReturnType<typeof readPackageScripts>>

/**
 * Names why Vite does not resolve: the unreadable manifest first (it also stops Node's resolution, so it is the cause), then the resolution gap.
 *
 * Called by {@link readViteWorkspaceGaps} when the Vite lookup finds nothing.
 *
 * @param workspace - The package root.
 * @param reason - Why the lookup found nothing.
 * @param manifest - The manifest reading of {@link readPackageScripts}.
 * @returns One or two gaps, the manifest's first.
 * @example
 * await unresolvedGapsOf('/repo', 'not-installed', { scripts: {} }) // => [{ code: 'PREREQUISITE_MISSING', message: '…' }]
 */
async function unresolvedGapsOf(
  workspace: string,
  reason: ViteNotFoundReason,
  manifest: PackageManifestReading,
  preferVitePlus: boolean,
): Promise<NonEmptyGaps> {
  const resolutionGap = await resolutionGapOf(workspace, reason, preferVitePlus)
  if ('problem' in manifest)
    return [
      { code: 'VITE_UNSUPPORTED', message: manifest.problem },
      resolutionGap,
    ]
  return [resolutionGap]
}

/**
 * Picks the gap for the reason Vite does not resolve: Yarn Plug-n-Play, a Vite outside the repository or not Vite, a misrouted Next workspace or a missing install.
 *
 * Called by {@link unresolvedGapsOf}.
 *
 * @param workspace - The package root, searched for a Next executable.
 * @param reason - Why the lookup found nothing.
 * @param preferVitePlus - `true` when `scripts.dev` invokes `vp`.
 * @returns The gap, with a status wording when the start's wording presumes a choice nobody made.
 * @example
 * await resolutionGapOf('/repo', 'yarn-pnp', false) // => { code: 'VITE_UNSUPPORTED', message: VITE_PNP_MESSAGE }
 */
async function resolutionGapOf(
  workspace: string,
  reason: ViteNotFoundReason,
  preferVitePlus: boolean,
): Promise<ViteWorkspaceGap> {
  if (reason === 'yarn-pnp')
    return { code: 'VITE_UNSUPPORTED', message: VITE_PNP_MESSAGE }
  // A Vite that is present but unusable is no plain missing install, so it never suggests installing Vite or a Next misroute.
  if (reason === 'outside-repository')
    return {
      code: 'PREREQUISITE_MISSING',
      message: VITE_OUTSIDE_REPOSITORY_MESSAGE,
    }
  if (reason === 'not-vite')
    return { code: 'PREREQUISITE_MISSING', message: VITE_NOT_VITE_MESSAGE }
  if (await hasNextExecutable(workspace))
    return {
      code: 'ADAPTER_MISROUTE',
      message: VITE_ADAPTER_MISROUTE_MESSAGE,
      statusMessage: VITE_NOT_AVAILABLE_FOR_NEXT_MESSAGE,
    }
  return {
    code: 'PREREQUISITE_MISSING',
    message: preferVitePlus
      ? VITE_PLUS_NOT_INSTALLED_MESSAGE
      : VITE_NOT_INSTALLED_MESSAGE,
  }
}

/**
 * Judges the run's Node against Vite's `engines.node`, naming a Node version or a range Codebook cannot read as such instead of as excluded.
 *
 * Called by {@link readViteWorkspaceGaps} when the found Vite declares `engines.node`.
 *
 * @param installation - The found Vite, named in the sentence.
 * @param enginesNode - Vite's `engines.node` range.
 * @param readNode - Reads the run's Node version; `undefined` when no Node is configured; rejects when a configured Node cannot run, which is named as such.
 * @returns The version read, whether it is inside, and the gap when it is not or cannot be judged.
 * @example
 * await readEnginesGap(installation, '^18.0.0', async () => 'v24.22.1') // => { nodeVersion: 'v24.22.1', nodeSatisfiesEngines: false, gap: { code: 'VITE_UNSUPPORTED', message: '…' } }
 */
async function readEnginesGap(
  installation: ViteInstallation,
  enginesNode: string,
  readNode: () => Promise<string | undefined>,
): Promise<{
  nodeVersion?: string
  nodeSatisfiesEngines?: boolean
  gap?: ViteWorkspaceGap
}> {
  const nodeVersion = await readNode().catch((error: unknown) =>
    // A cancelled run stays cancelled; a Node that is set but cannot run is named as such, never as not set.
    error instanceof Error && error.name === 'AbortError'
      ? Promise.reject(error)
      : { unrunnable: error instanceof Error ? error.message : String(error) },
  )
  if (typeof nodeVersion === 'object')
    return {
      gap: {
        code: 'PREREQUISITE_MISSING',
        message: viteNodeUnrunnableMessage(nodeVersion.unrunnable),
      },
    }
  if (nodeVersion === undefined)
    return {
      gap: {
        code: 'PREREQUISITE_MISSING',
        message: VITE_NODE_NOT_CONFIGURED_MESSAGE,
      },
    }
  const nodeSatisfiesEngines = satisfiesNodeRange(enginesNode, nodeVersion)
  if (nodeSatisfiesEngines) return { nodeVersion, nodeSatisfiesEngines }
  // A version or a range Codebook cannot read is named as unreadable, never as excluding the Node.
  const message = !isReadableNodeVersion(nodeVersion)
    ? viteNodeVersionUnknownMessage(
        installation.version,
        enginesNode,
        nodeVersion,
      )
    : isReadableNodeRange(enginesNode)
      ? viteEnginesMessage(installation.version, enginesNode, nodeVersion)
      : viteEnginesUnknownMessage(
          installation.version,
          enginesNode,
          nodeVersion,
        )
  return {
    nodeVersion,
    nodeSatisfiesEngines,
    gap: { code: 'VITE_UNSUPPORTED', message },
  }
}

/** The script judgement of {@link readScriptGaps}: ready with the accepted script, or blocked with at least one gap. */
type ScriptReading =
  | { ready: true; devScript: ViteDevScriptReadiness; script: ViteDevScript }
  | { ready: false; devScript: ViteDevScriptReadiness; gaps: NonEmptyGaps }

/**
 * Judges the `dev` script itself: the accepted script, or the gap that refuses it.
 * A declared `devServer.command` stands in for a script outside the grammar or a missing one, never for one Codebook starts by itself, so the project's own script stays what a run follows.
 *
 * Called by {@link readScriptGaps}.
 *
 * @param workspace - The package root a `--config` must stay inside.
 * @param dev - The value of `scripts.dev`.
 * @param command - The declared `devServer.command`.
 * @returns The script's state and the script to start, or the state and the gap.
 * @example
 * readDevScript('/repo', 'node ./scripts/dev.mjs', 'vite') // => { devScript: { form: 'refused', refused: ['the command word node'] }, script: { assignments: {}, … } }
 */
function readDevScript(
  workspace: string,
  dev: unknown,
  command: string | undefined,
): { devScript: ViteDevScriptReadiness } & (
  { script: ViteDevScript } | { gap: ViteWorkspaceGap }
) {
  const gapOf = (message: string): { gap: ViteWorkspaceGap } => ({
    gap: { code: 'VITE_UNSUPPORTED', message },
  })
  const own =
    typeof dev === 'string' ? parseViteDevScript(dev, workspace) : undefined
  if (own?.accepted) {
    const { skippedStatements } = own.script
    const devScript: ViteDevScriptReadiness = {
      form: 'accepted',
      ...(skippedStatements === undefined ? {} : { skippedStatements }),
    }
    return command === undefined
      ? { devScript, script: own.script }
      : { devScript, ...gapOf(VITE_COMMAND_NOT_NEEDED_MESSAGE) }
  }
  const devScript: ViteDevScriptReadiness = own
    ? { form: 'refused', refused: own.refused }
    : { form: 'absent' }
  if (command === undefined)
    return {
      devScript,
      gap: {
        ...gapOf(
          own ? viteScriptMessage(own.refused) : VITE_NO_DEV_SCRIPT_MESSAGE,
        ).gap,
        liftedByCommand: true,
      },
    }
  const declared = parseViteDevScript(command, workspace)
  return declared.accepted
    ? { devScript, script: declared.script }
    : { devScript, ...gapOf(viteScriptMessage(declared.refused)) }
}

/**
 * Judges the manifest's scripts: the `dev` script state, and either the script to start or the gaps in the order a start refuses them.
 *
 * Called last by {@link readViteWorkspaceGaps}, after the Vite and Node checks.
 *
 * @param workspace - The package root the script's `--config` must stay inside.
 * @param manifest - The manifest reading of {@link readPackageScripts}.
 * @param command - The declared `devServer.command` ({@link readDevScript}).
 * @returns Ready with the script to start, or blocked with at least one gap.
 * @example
 * readScriptGaps('/repo', { scripts: { dev: 'vite' } }) // => { ready: true, devScript: { form: 'accepted' }, script: … }
 */
function readScriptGaps(
  workspace: string,
  manifest: PackageManifestReading,
  command?: string,
): ScriptReading {
  if ('problem' in manifest)
    return {
      ready: false,
      devScript: { form: 'absent' },
      gaps: [{ code: 'VITE_UNSUPPORTED', message: manifest.problem }],
    }
  const { dev, predev } = manifest.scripts
  const reading = readDevScript(workspace, dev, command)
  const { devScript } = reading
  // A `predev` blocks an accepted script too.
  const predevGaps: ViteWorkspaceGap[] =
    predev === undefined
      ? []
      : [{ code: 'VITE_UNSUPPORTED', message: VITE_PREDEV_MESSAGE }]
  const [predevGap] = predevGaps
  if (!('gap' in reading))
    return predevGap
      ? { ready: false, devScript, gaps: [predevGap] }
      : { ready: true, devScript, script: reading.script }
  // A missing script is named before its `predev`, a refused one after it.
  return {
    ready: false,
    devScript,
    gaps:
      devScript.form === 'absent' || !predevGap
        ? [reading.gap, ...predevGaps]
        : [predevGap, reading.gap],
  }
}

/**
 * Checks whether the package's `dev` script, or the declared command that stands in for it, invokes `vp`, so Vite resolution checks `node_modules/vite-plus` before any unrelated direct or hoisted `node_modules/vite` even when trailing flags or subcommands fail script grammar validation.
 * Called by {@link readViteWorkspaceGaps}.
 * @param manifest - Parsed scripts from {@link readPackageScripts}.
 * @param command - The declared `devServer.command`; it wins, since it is what starts.
 * @returns `true` when the command or `scripts.dev` invokes `vp` after any leading assignments.
 * @example prefersVitePlusFromManifest({ scripts: { dev: 'vp dev --strictPort' } }) // => true
 */
function prefersVitePlusFromManifest(
  manifest: PackageManifestReading,
  command: string | undefined,
): boolean {
  if (command !== undefined) return isVitePlusDevCommand(command)
  if ('problem' in manifest || typeof manifest.scripts.dev !== 'string')
    return false
  return isVitePlusDevCommand(manifest.scripts.dev)
}

/**
 * Evaluates the resolved Vite installation's major version and `engines.node` range, populating `facts` and returning any blocking gaps.
 * Called by {@link readViteWorkspaceGaps}.
 * @param installation - Resolved Vite installation.
 * @param readNode - Reads the run's Node version when `engines.node` is present.
 * @param firstGapOnly - Stop at the first gap when `true`.
 * @param facts - Facts record updated in place with `nodeVersion` and `nodeSatisfiesEngines`.
 * @returns Gaps found before script validation.
 * @example await readInstallationGaps(installation, readNode, false, facts)
 */
async function readInstallationGaps(
  installation: ViteInstallation,
  readNode: () => Promise<string | undefined>,
  firstGapOnly: boolean,
  facts: ViteWorkspaceFacts,
): Promise<ViteWorkspaceGap[]> {
  const gaps: ViteWorkspaceGap[] = []
  if (!facts.supported) {
    gaps.push({
      code: 'VITE_UNSUPPORTED',
      message: viteMajorMessage(installation.version),
    })
    if (firstGapOnly) return gaps
  }
  if (!installation.enginesNode) return gaps
  const engines = await readEnginesGap(
    installation,
    installation.enginesNode,
    readNode,
  )
  facts.nodeVersion = engines.nodeVersion
  facts.nodeSatisfiesEngines = engines.nodeSatisfiesEngines
  if (engines.gap) gaps.push(engines.gap)
  return gaps
}

/**
 * Combines installation gaps and script reading into the final {@link ViteWorkspaceReading}.
 * Called by {@link readViteWorkspaceGaps}.
 * @param facts - Collected workspace facts.
 * @param installation - Resolved Vite installation.
 * @param earlierGaps - Major and `engines.node` gaps found before script validation.
 * @param scripts - Result of {@link readScriptGaps}.
 * @returns Ready reading when neither installation nor scripts have gaps; otherwise a non-empty gap reading.
 * @example combineWorkspaceReading(facts, installation, [], scripts)
 */
function combineWorkspaceReading(
  facts: ViteWorkspaceFacts,
  installation: ViteInstallation,
  earlierGaps: readonly ViteWorkspaceGap[],
  scripts: ScriptReading,
): ViteWorkspaceReading {
  const [earlyFirst, ...earlyRest] = earlierGaps
  if (scripts.ready)
    return earlyFirst
      ? { ...facts, ready: false, gaps: [earlyFirst, ...earlyRest] }
      : {
          ...facts,
          ready: true,
          script: scripts.script,
          installation,
          gaps: [],
        }
  const [scriptFirst, ...scriptRest] = scripts.gaps
  return {
    ...facts,
    ready: false,
    gaps: earlyFirst
      ? [earlyFirst, ...earlyRest, scriptFirst, ...scriptRest]
      : [scriptFirst, ...scriptRest],
  }
}

/**
 * Checks everything about a workspace that is known before any process starts, once, for both the start and `codebook_status`.
 *
 * Why it exists: the start (`assessViteWorkspace`) and the status readiness (`readRepositoryAdapterReadiness`) used to carry two copies of these checks, which could disagree after a prerequisite changed. Both now call this function, so a start refuses exactly when status reports a gap.
 * The checks: the app's own Vite (found, no Yarn Plug-n-Play, supported major, `engines.node` read and including the run's Node) and the manifest's `dev` script (readable, present, no `predev`, inside the grammar).
 *
 * @param workspace - The package root.
 * @param readNode - Reads the run's Node version, called only when the Node gate is reached; `undefined` when no Node is configured. A reader that rejects (a configured Node that cannot run) gives the same `PREREQUISITE_MISSING` gap to a start and to `codebook_status`.
 * @param firstGapOnly - Stop at the first gap, as a start does, so nothing after a refusal is read (no Node process after an unsupported major).
 * @param repositoryRoot - Set for a nested app: Vite is resolved inside the repository only ({@link resolveViteInstallation}, decision D7); absent for the root app.
 * @param devServer - The run's `devServer` declaration; its `command` stands in for a `dev` script outside the grammar. Absent at status time.
 * @returns The facts found and the gaps, empty when `vite-dev` could start as far as this check can tell.
 * @example
 * const { gaps } = await readViteWorkspaceGaps('/repo', async () => 'v24.22.1', true)
 */
/**
 * Checks whether a root workspace declaring only `vite-plus` (without direct `vite`) lacks a root `index.html`, keeping `codebook_status` (`rootIsApp: false`) and `assessViteWorkspace` aligned against ambiguous monorepo root delegation.
 * Called by {@link readViteWorkspaceGaps}.
 */
async function readRootVpAppGap(
  workspace: string,
  repositoryRoot: string | undefined,
  manifest: PackageManifestReading,
): Promise<ViteWorkspaceGap | undefined> {
  if (
    repositoryRoot !== undefined ||
    'problem' in manifest ||
    !manifestDeclaresPackage(manifest.rawManifest, VITE_PLUS_PACKAGE_NAME) ||
    manifestDeclaresPackage(manifest.rawManifest, 'vite')
  )
    return undefined
  if (await isViteAppManifest(manifest.rawManifest, workspace)) return undefined
  return {
    code: 'VITE_UNSUPPORTED',
    message: VITE_PLUS_ROOT_NEEDS_INDEX_HTML_MESSAGE,
  }
}

export async function readViteWorkspaceGaps(
  workspace: string,
  readNode: () => Promise<string | undefined>,
  firstGapOnly: boolean,
  repositoryRoot?: string,
  devServer?: DevServerDeclaration,
): Promise<ViteWorkspaceReading> {
  const manifest = await readPackageScripts(workspace, repositoryRoot)
  const command = devServer?.command
  const preferVitePlus = prefersVitePlusFromManifest(manifest, command)
  const lookup = await resolveViteInstallation(
    workspace,
    repositoryRoot,
    preferVitePlus,
  )
  if (!lookup.found)
    return {
      ready: false,
      yarnPnp: lookup.reason === 'yarn-pnp',
      gaps: await unresolvedGapsOf(
        workspace,
        lookup.reason,
        manifest,
        preferVitePlus,
      ),
    }
  const { installation } = lookup
  const facts: ViteWorkspaceFacts = {
    installation,
    yarnPnp: false,
    supported: (VITE_SUPPORTED_MAJORS as readonly number[]).includes(
      installation.major,
    ),
  }
  const earlierGaps = await readInstallationGaps(
    installation,
    readNode,
    firstGapOnly,
    facts,
  )
  const [earlyFirst] = earlierGaps
  if (firstGapOnly && earlyFirst)
    return { ...facts, ready: false, gaps: [earlyFirst] }
  const scripts = readScriptGaps(workspace, manifest, command)
  facts.devScript = scripts.devScript
  const rootVpGap = scripts.ready
    ? await readRootVpAppGap(workspace, repositoryRoot, manifest)
    : undefined
  const allEarlierGaps = rootVpGap ? [...earlierGaps, rootVpGap] : earlierGaps
  return combineWorkspaceReading(facts, installation, allEarlierGaps, scripts)
}
