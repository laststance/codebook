import type { z } from 'zod'

import { DEV_SERVER_ENV_LIMIT } from '../constants'

/**
 * Adds an issue for a declared environment that is empty or too long, and one for each variable that is refused.
 *
 * Why it exists: a dev server (`devServer.env`) and a node-server run (`env`) take the same declaration under the same rules, so one function reports them. Called from the refinements of {@link devServerDeclarationSchema} and {@link nodeServerConfigSchema}.
 * @param env - The declared variables; nothing is reported when the declaration has none.
 * @param problemOf - Why one variable is refused ({@link devServerEnvProblem}), or `undefined`.
 * @param context - The refinement context that receives the issues at `env` and `env.<name>`.
 * @example addEnvironmentIssues({ NODE_OPTIONS: '--inspect' }, devServerEnvProblem, context) // adds an issue at ['env', 'NODE_OPTIONS']
 */
export function addEnvironmentIssues(
  env: Readonly<Record<string, string>> | undefined,
  problemOf: (name: string, value: string) => string | undefined,
  context: z.RefinementCtx,
): void {
  if (env === undefined) return
  const entries = Object.entries(env)
  if (entries.length < 1 || entries.length > DEV_SERVER_ENV_LIMIT)
    context.addIssue({
      code: 'custom',
      path: ['env'],
      message: `expected 1 to ${DEV_SERVER_ENV_LIMIT} variables.`,
    })
  for (const [name, value] of entries) {
    const problem = problemOf(name, value)
    if (problem)
      context.addIssue({
        code: 'custom',
        path: ['env', name],
        message: problem,
      })
  }
}
