import {
  ACTIVE_TIMEOUT_MS,
  BASH_SCRIPT_MINIMUM_EXTENSION_VERSION,
  BASH_SCRIPT_PROFILE,
  BASH_SCRIPT_RUN_TIMEOUT_MS,
  BASH_SCRIPT_SOURCE_LIMIT_BYTES,
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_RUN_TIMEOUT_MS,
} from './constants'
import {
  NODE_SCRIPT_ARG_MAX_CHARS,
  NODE_SCRIPT_ARGS_MAX_BYTES,
  NODE_SCRIPT_MAX_ARGS,
} from './nodeScriptArgsConstants'

/**
 * Describes the `bash-script` profile for `codebook_status`: what it runs, its limits, what is missing here, and that a run is saved.
 * Called by `StudyService.status`.
 * @param prerequisites - Whether a script can run on this machine, and what is missing.
 * @returns The profile's entry in `codebook_status.profiles`.
 * @example describeBashScriptProfile({ ready: true, missing: [] }).id // => 'bash-script'
 */
export function describeBashScriptProfile(prerequisites: {
  ready: boolean
  missing: string[]
}) {
  return {
    id: BASH_SCRIPT_PROFILE,
    title: 'Repository Bash script',
    description:
      "Run one Bash script of the repository once, with its arguments and the Bash its first line names (3.2 or later, so the Bash of macOS too), after the learner confirms: Codebook's own `codebook-bash` debugger pauses it at declared lines of the script and of the files it sources, beside its live output.",
    adapter: 'bash',
    helpUri: 'codebook://help/bash-script',
    minimumExtensionVersion: BASH_SCRIPT_MINIMUM_EXTENSION_VERSION,
    configurationVersions: [1],
    requiresConfiguration: true,
    actions: [],
    items: [],
    expectations: [],
    requiredLinks: [],
    capturePhases: [],
    limits: {
      activeTimeoutMs: ACTIVE_TIMEOUT_MS,
      scriptRunningTimeoutMs: BASH_SCRIPT_RUN_TIMEOUT_MS,
      runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      configurationBytes: REPOSITORY_CONFIG_LIMIT_BYTES,
      sourceBytes: { bash: BASH_SCRIPT_SOURCE_LIMIT_BYTES },
      stops: CONFIGURED_OBSERVATION_LIMIT,
      inspections: REPOSITORY_INSPECTION_LIMIT,
      args: {
        maxCount: NODE_SCRIPT_MAX_ARGS,
        maxArgChars: NODE_SCRIPT_ARG_MAX_CHARS,
        maxTotalBytes: NODE_SCRIPT_ARGS_MAX_BYTES,
      },
    },
    prerequisites: {
      ...prerequisites,
      repositoryChecks:
        "The script's first line, the Bash it names, and every stop's line are checked when `bash-script` starts, never during `codebook_status`. The learner confirms one run in an editor dialog before the script starts.",
    },
    recording: {
      available: true,
      reason:
        'A Bash script run is saved as a Bash script replay by Save learning replay or codebook_explain_node_history (see codebook://help/bash-script, section save): its output, the executed source, the stack and values of each stop, and its exit code. It has no application video.',
    },
  }
}
