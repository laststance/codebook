import { z } from 'zod'

import { DEV_SERVER_ENV_LIMIT, LARAVEL_API } from './constants'
import { environmentSchema } from './devServerDeclarationSchema'
import { addEnvironmentIssues } from './utils/addEnvironmentIssues'
import { phpServerEnvProblem } from './utils/phpServerEnvProblem'

/**
 * The optional `phpServer` declaration of a `laravel-dev` configuration: variables for the PHP that serves the application.
 * It is a field of its own beside `devServer`, which speaks to Vite: each of the two servers has an environment, and a reader has to see which one a name goes to.
 * Read by {@link laravelRepositoryConfigSchema}; every other adapter refuses the key.
 * @example phpServerDeclarationSchema.parse({ env: { QUEUE_CONNECTION: 'sync' } }) // => same object
 */
export const phpServerDeclarationSchema = z
  .strictObject({
    env: environmentSchema.describe(
      `Environment variables for PHP: 1 to ${DEV_SERVER_ENV_LIMIT} plain names and values, such as QUEUE_CONNECTION=sync, with which a queued job runs in the request that queued it. They win over the project's .env file. No secret (this configuration is saved), and none that Codebook sets itself (APP_URL, PHP_CLI_SERVER_WORKERS, PHP_INI_SCAN_DIR, XDEBUG_*).`,
    ),
  })
  .superRefine((phpServer, context) => {
    addEnvironmentIssues(phpServer.env, phpServerEnvProblem, context)
  })
  .describe(
    `Optional (API ${LARAVEL_API}, laravel-dev only). Declare it only when the page's request needs another setting than the project's .env file gives.`,
  )
