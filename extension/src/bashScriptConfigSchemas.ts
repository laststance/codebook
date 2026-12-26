import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_INSPECTION_PATH_LIMIT_CHARS,
} from './constants'
import { lldbStopInspectionsSchema } from './lldbStopInspectionsSchema'
import { nodePackageRootSchema } from './nodeLaunchSchemas'
import {
  NODE_SCRIPT_ARGS_MAX_BYTES,
  NODE_SCRIPT_MAX_ARGS,
} from './nodeScriptArgsConstants'
import {
  argsUtf8ByteLength,
  nodeScriptArgSchema,
} from './nodeScriptConfigSchemas'
import { nodeTestStopSchema } from './nodeTestConfigSchemas'
import {
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
} from './repositoryConfigSchemas'
import { repositoryPathSchema } from './sourceSchemas'
import { addConfigurationSizeIssue } from './utils/addConfigurationSizeIssue'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

/** What a chat reads about the inspections of a Bash stop, in the `codebook://help/bash-script` schema. */
const BASH_INSPECTIONS_DESCRIPTION =
  'Every stop needs at least one inspection with mode "value" and required true. A path is a variable\'s name (`usage`), an array element by index or key (`files[0]`, `count[apples]`), an argument of the running function or of the script (`$1`, `$#`), the last command\'s exit code (`$?`), `PIPESTATUS`, `PWD`, or where the script stands: `$0`, `BASH_SOURCE[0]`, `FUNCNAME[0]`, `BASH_LINENO[0]`, `LINENO` (index 0 is the paused frame). It is looked up by name and never evaluated. Values are read when Bash is about to run the stop\'s line, so a variable that this line sets is not set yet: require one set above it, or declare the stop on a later line. Mode "type" reads text, array or reference (a `local -n`).'

const BASH_INSPECTION_PATH =
  /^(?:\$(?:0|[1-9]\d{0,2}|[?#])|[A-Za-z_]\w*(?:\[[^\]\p{Cc}]+\])?)$/u

const bashInspectionPathSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_INSPECTION_PATH_LIMIT_CHARS)
  .regex(
    BASH_INSPECTION_PATH,
    'Use a variable name such as `usage`, an element such as `files[0]`, or `$0`, `$1`, `$#`, `$?`.',
  )

const bashStopInspectionsSchema = lldbStopInspectionsSchema(
  bashInspectionPathSchema,
  BASH_INSPECTIONS_DESCRIPTION,
)

const bashAdditionalStopSchema = nodeTestStopSchema.extend({
  inspections: bashStopInspectionsSchema,
})

/**
 * Bounds one run of a Bash script of the opened repository (`profile: "bash-script"`, `adapter: "bash"`) before the learner is asked or anything starts.
 *
 * Why it exists: a script does whatever it does, so the declaration names the script, its arguments and the lines to pause on, and nothing that is itself a command: no shell text, no environment, no Bash option.
 * Called by `StudyService` when starting a `bash-script` run and by {@link planBashScriptExecution}.
 *
 * @example
 * ```ts
 * bashScriptConfigSchema.parse({ version: 1, adapter: 'bash', book, script: 'scripts/check', args: ['--fast'], source, inspections })
 * // => { …, cwd: '.', expectedExitCode: 0 }
 * ```
 */
export const bashScriptConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z
      .literal('bash')
      .describe(
        "Codebook's own Bash debugger: it runs the script once with the Bash its first line names (3.2 or later) and pauses it on the declared lines.",
      ),
    book: repositoryBookSelectionSchema,
    script: repositoryPathSchema
      .refine(
        (path) => !path.startsWith('-'),
        'The path cannot begin with "-".',
      )
      .describe(
        'Repository-relative path of the script to run, for example `scripts/check`. Its first line has to name Bash (`#!/bin/bash`, `#!/usr/bin/env bash`). It need not be cited itself: a stop may lie in a file it sources.',
      ),
    args: z
      .array(nodeScriptArgSchema)
      .max(
        NODE_SCRIPT_MAX_ARGS,
        `Declare at most ${NODE_SCRIPT_MAX_ARGS} script arguments.`,
      )
      .default([])
      .describe(
        `The script's arguments, each passed as it is and never through a shell (at most ${NODE_SCRIPT_MAX_ARGS}, no control characters). Saved learning keeps their number, not their values.`,
      ),
    cwd: nodePackageRootSchema.describe(
      'The folder the script starts in, relative to the repository: "." or a folder such as "packages/app".',
    ),
    expectedExitCode: z
      .number()
      .int()
      .min(0)
      .max(255)
      .default(0)
      .describe(
        'The exit code the script should end with: 0 unless the article explains a failure. Another code does not fail the run; the result names both.',
      ),
    source: repositorySourceStopSchema,
    inspections: bashStopInspectionsSchema,
    additionalStops: z
      .array(bashAdditionalStopSchema)
      .max(CONFIGURED_OBSERVATION_LIMIT - 1)
      .optional(),
  })
  .superRefine((configuration, context) => {
    addStopInspectionIssues(configuration, context)
    addConfigurationSizeIssue(configuration, context, 'Bash script')
    if (argsUtf8ByteLength(configuration.args) > NODE_SCRIPT_ARGS_MAX_BYTES)
      context.addIssue({
        code: 'custom',
        path: ['args'],
        message: `Script arguments exceed ${NODE_SCRIPT_ARGS_MAX_BYTES} bytes in total.`,
      })
  })

/** A parsed `bash-script` declaration. */
export type BashScriptConfiguration = z.infer<typeof bashScriptConfigSchema>
