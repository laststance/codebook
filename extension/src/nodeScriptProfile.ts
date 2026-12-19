import {
  ACTIVE_TIMEOUT_MS,
  CONFIGURED_OBSERVATION_LIMIT,
  NODE_SCRIPT_BUN_MINIMUM_API,
  NODE_SCRIPT_BUN_MINIMUM_VERSION,
  NODE_SCRIPT_MINIMUM_EXTENSION_VERSION,
  NODE_SCRIPT_PROFILE,
  NODE_SCRIPT_RUN_TIMEOUT_MS,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SETUP_TIMEOUT_MS,
  REPOSITORY_SOURCE_LIMIT_BYTES,
} from './constants'
import {
  NODE_SCRIPT_ARG_MAX_CHARS,
  NODE_SCRIPT_ARGS_MAX_BYTES,
  NODE_SCRIPT_MAX_ARGS,
} from './nodeScriptArgsConstants'
import type { RepositoryPackageManagerStatus } from './utils/describeRepositoryPackageManager'

/** What `codebook_status` says about the repository's own tsx, native Node 24 TypeScript, and explicit Bun: checked at start when declared. */
const NODE_SCRIPT_LOADER_NOTE = `The repository's own tsx is checked at start when loader is tsx (the default for TypeScript entries): a missing tsx, or one without a loader file inside the repository, is refused with NODE_SCRIPT_SOURCE_REFUSED (reason tsx-missing), and a tsx that resolves outside the repository with reason outside-package. Declaring loader: "node" explicitly runs erasable TypeScript (.ts, .mts, .cts) natively on Node 24+ without tsx. Since API ${NODE_SCRIPT_BUN_MINIMUM_API}, declaring loader: "bun" explicitly checks the learner's Bun ${NODE_SCRIPT_BUN_MINIMUM_VERSION}+ at start (refused with NODE_SCRIPT_SOURCE_REFUSED reason bun-missing, bun-too-old, or bun-unusable; external Node remains a profile prerequisite as in node-server, and library cannot combine with loader: "bun").`

/**
 * Describes the node-script profile for `codebook_status`: its identity, its limits and its machine prerequisites, so an agent knows before a start whether a script run can happen here and what is missing.
 * Called by {@link StudyService.status} with the environment's report.
 * @param prerequisites - Whether the profile can start here and each missing item, named (Node, `ps`, a supported system, the owned adapter), and the repository's package manager (`repositoryPackageManager`: name, found and version, or `unknown`/`unsupported`/`missing` with its reason), which only a run with `library` needs.
 * @returns The profile entry; it has no action, because the script starts itself once the learner confirms.
 * @example
 * describeNodeScriptProfile({ ready: false, missing: ['node-script needs ps.'] }).prerequisites.ready // => false
 */
export function describeNodeScriptProfile(prerequisites: {
  ready: boolean
  missing: string[]
  repositoryPackageManager?: RepositoryPackageManagerStatus
}) {
  return {
    id: NODE_SCRIPT_PROFILE,
    title: 'Repository Node script run',
    description:
      "Run one of the repository's own Node scripts once after the learner confirms it, and stop in the script's own source with ordered native Node source stops.",
    requiresConfiguration: true,
    configurationVersions: [1],
    minimumExtensionVersion: NODE_SCRIPT_MINIMUM_EXTENSION_VERSION,
    helpUri: 'codebook://help/node-script',
    adapter: 'node-script',
    actions: [],
    items: [],
    expectations: [],
    requiredLinks: [],
    capturePhases: [],
    limits: {
      runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      scriptRunningTimeoutMs: NODE_SCRIPT_RUN_TIMEOUT_MS,
      setupTimeoutMs: REPOSITORY_SETUP_TIMEOUT_MS,
      activeTimeoutMs: ACTIVE_TIMEOUT_MS,
      pauseHoldTimeoutMs: REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
      activeBudget: 'per-action',
      configurationBytes: REPOSITORY_CONFIG_LIMIT_BYTES,
      stops: CONFIGURED_OBSERVATION_LIMIT,
      inspections: REPOSITORY_INSPECTION_LIMIT,
      args: {
        maxCount: NODE_SCRIPT_MAX_ARGS,
        maxArgChars: NODE_SCRIPT_ARG_MAX_CHARS,
        maxTotalBytes: NODE_SCRIPT_ARGS_MAX_BYTES,
      },
      sourceBytes: { typescript: REPOSITORY_SOURCE_LIMIT_BYTES },
    },
    prerequisites: {
      ...prerequisites,
      repositoryChecks: NODE_SCRIPT_LOADER_NOTE,
    },
    recording: {
      available: false,
      reason:
        'A script run is saved as a Script replay by Save learning replay or codebook_explain_node_history (see codebook://help/node-script, section save); it has no application video.',
    },
  }
}
