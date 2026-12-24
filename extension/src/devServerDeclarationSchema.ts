import { z } from 'zod'

import {
  DEV_SERVER_COMMAND_LIMIT_CHARS,
  DEV_SERVER_ENV_LIMIT,
  DEV_SERVER_ENV_VALUE_LIMIT_CHARS,
  START_OPTIONS_API,
} from './constants'
import { devServerEnvProblem } from './utils/devServerEnvProblem'

const ENV_VALUE_TEXT = `expected text of at most ${DEV_SERVER_ENV_VALUE_LIMIT_CHARS} characters, such as "0".`

/**
 * The optional `devServer` declaration of a version 3 `vite-dev` or `react-scripts-dev` configuration (MCP API 1.64): what the app's own start script cannot say to Codebook.
 * Only the shape and the variables are checked here; `command` is read with the adapter's own start-script grammar by {@link validateOperations}, and whether the project needs it by the workspace check ({@link readViteWorkspaceGaps}, {@link readReactScriptsPackageReadiness}).
 * Read by the version 3 repository-browser configuration; every other adapter and every older version refuses the key.
 * @example
 * devServerDeclarationSchema.parse({ env: { HTTPS: '0' } }) // => same object
 * devServerDeclarationSchema.parse({ command: 'react-scripts start' }) // => same object
 */
export const devServerDeclarationSchema = z
  .strictObject({
    command: z
      .string()
      .min(1)
      .max(DEV_SERVER_COMMAND_LIMIT_CHARS)
      .optional()
      .describe(
        'Only when the start script is one Codebook refuses because it wraps the server\'s own start (concurrently …, node ./scripts/dev.mjs): the one command in it that starts the server, read from the script, for example "react-scripts start" or "vite --port 4183". The same forms are accepted as for the script itself, without NAME=value before it (use env). It is never run by a shell, and nothing else of the script runs.',
      ),
    env: z
      .record(
        z.string(),
        z
          .string(ENV_VALUE_TEXT)
          .max(DEV_SERVER_ENV_VALUE_LIMIT_CHARS, ENV_VALUE_TEXT),
      )
      .optional()
      .describe(
        `Environment variables for the dev server, as the learner would write them before the command (HTTPS=0 pnpm dev): 1 to ${DEV_SERVER_ENV_LIMIT} plain names and values. They win over the start script's own assignments and over .env files. No secret (this configuration is saved), and none that Codebook sets itself (HOST, BROWSER, CI) or that loads code (NODE_OPTIONS).`,
      ),
  })
  .superRefine((devServer, context) => {
    if (devServer.command === undefined && devServer.env === undefined)
      context.addIssue({
        code: 'custom',
        message:
          'expected command, env or both; leave devServer out when neither is needed.',
      })
    const entries = Object.entries(devServer.env ?? {})
    if (
      devServer.env !== undefined &&
      (entries.length < 1 || entries.length > DEV_SERVER_ENV_LIMIT)
    )
      context.addIssue({
        code: 'custom',
        path: ['env'],
        message: `expected 1 to ${DEV_SERVER_ENV_LIMIT} variables.`,
      })
    for (const [name, value] of entries) {
      const problem = devServerEnvProblem(name, value)
      if (problem)
        context.addIssue({
          code: 'custom',
          path: ['env', name],
          message: problem,
        })
    }
  })
  .describe(
    `Optional (API ${START_OPTIONS_API}, vite-dev and react-scripts-dev, version 3). Declare it only when the app does not start as its own dev (or start) script says: with env for a variable its config reads, or with command for a script that wraps the start.`,
  )

/** The parsed `devServer` declaration: the server's start command, its environment variables, or both. */
export type DevServerDeclaration = z.infer<typeof devServerDeclarationSchema>
