import { MAX_EXPLANATION_CHARS } from '../constants'
import type { InstanceId, RunId, WorkspaceKey } from '../domainTypes'
import type { NodeOptionsDeclaration } from '../nodeOptionsSchema'
import type {
  NodeScriptHistoryHeader,
  NodeScriptHistoryHeaderDraft,
  NodeScriptHistoryLibrary,
} from '../nodeScriptHistorySchemas'

/** What {@link buildNodeScriptHistoryHeader} reads of the run. */
export type NodeScriptHistoryHeaderInput = {
  workspaceKey: WorkspaceKey
  instanceId: InstanceId
  runId: RunId
  /** The run's creation time in milliseconds. */
  createdAtMs: number
  /** The question the run answers; defaults to a generic one until the chat saves its own with its learning material. */
  question?: string
  packageRoot: string
  entry: string
  loader: NodeScriptHistoryHeader['loader']
  declaredStops: NodeScriptHistoryHeader['declaredStops']
  sourceHashes: NodeScriptHistoryHeader['sourceHashes']
  repositoryRevision: NodeScriptHistoryHeader['repositoryRevision']
  /** The library the run declares (API 1.33); its presence makes a non-arg history format 2 (or stays on format 3 when combined with `argCount`). Only the declared identity: the build's results are journal events. */
  library?: NodeScriptHistoryLibrary
  /** Number of bounded CLI arguments declared for the run (API 1.55); omitted when `0` or `undefined` so plain no-arg runs stay on format 1 (or format 2 with `library`), and a positive count stamps format 3 while raw argument values stay strictly in memory. */
  argCount?: number
  /** The declared start options of Node (API 1.63); their presence makes the history format 5. */
  nodeOptions?: NodeOptionsDeclaration
}

/**
 * Builds the header a node-script history starts with: the run's identity, the script (`packageRoot`, `entry`, `loader`), the declared stops, the repository revision, the hashes of the declared sources, and optionally `library`, `nodeOptions` and/or positive `argCount` (never raw CLI `args`). It has no request.
 * Called by {@link startNodeScriptHistory} just before the history starts.
 * @param input - The run's identity and prepared script.
 * @returns The header without its `formatVersion`, which the store stamps: format 4 when `loader === 'bun'`, else format 5 when `nodeOptions` is declared, else format 3 when `argCount > 0`, else format 2 when `library` is declared, else format 1.
 * @example buildNodeScriptHistoryHeader(input).entry // => 'scripts/seed.mjs'
 */
export function buildNodeScriptHistoryHeader(
  input: NodeScriptHistoryHeaderInput,
): NodeScriptHistoryHeaderDraft {
  return {
    profile: 'node-script',
    workspaceKey: input.workspaceKey,
    studyId: `${input.instanceId}_${input.runId}`,
    instanceId: input.instanceId,
    runId: input.runId,
    createdAt: new Date(input.createdAtMs).toISOString(),
    question:
      input.question?.slice(0, MAX_EXPLANATION_CHARS) || 'Node script run',
    packageRoot: input.packageRoot,
    entry: input.entry,
    loader: input.loader,
    declaredStops: input.declaredStops,
    repositoryRevision: input.repositoryRevision,
    sourceHashes: input.sourceHashes,
    ...(input.library === undefined ? {} : { library: input.library }),
    ...(input.argCount !== undefined && input.argCount > 0
      ? { argCount: input.argCount }
      : {}),
    ...(input.nodeOptions === undefined
      ? {}
      : { nodeOptions: input.nodeOptions }),
  }
}
