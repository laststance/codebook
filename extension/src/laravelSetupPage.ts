import { createLaravelServer } from './createLaravelServer'
import { createPhpRunSecrets } from './createPhpRunSecrets'
import type { DevelopmentServerAdapter } from './developmentServerAdapter'
import { createLaravelAdapter } from './laravelDevAdapter'
import type { LaravelPlan, LaravelServer } from './laravelRunTypes'
import { buildPhpEnvironment } from './utils/buildPhpEnvironment'
import { laravelEntryRefusal } from './utils/laravelEntryRefusal'
import { laravelViteHandleOf } from './utils/laravelViteHandle'
import { planLaravelRun } from './utils/planLaravelRun'
import { readPhpCodeLines } from './utils/readPhpCodeLines'
import { removeLeftPhpRuns } from './utils/removeLeftPhpRuns'
import { resolveLaravelPackage } from './utils/resolveLaravelPackage'

/** The PHP that serves a Laravel page while the learner signs in. */
export type LaravelSetupPage = {
  plan: LaravelPlan
  /** What starts everything but PHP: Vite where the plan needs one. */
  adapter: DevelopmentServerAdapter
  /**
   * Starts PHP beside what the adapter started, and waits until the sign-in path answered.
   * @returns Where the page is opened.
   */
  serve(
    started: Awaited<ReturnType<DevelopmentServerAdapter['start']>>,
  ): Promise<{ origin: string }>
  /** Ends PHP; does nothing for one that was never started. */
  close(): Promise<void>
}

/** A setup shows no stop, so nobody listens to what PHP's debugger would tell. */
const NOBODY = {
  isOfPage: (): boolean => false,
  judgeHit: async () =>
    ({ action: 'pass', reason: 'unknown-request' }) as const,
  onHitDropped: (): void => undefined,
  onSecrets: (): void => undefined,
  onPause: (): void => undefined,
  onOutput: (): void => undefined,
  onForeignMove: (): void => undefined,
}

/**
 * Plans the PHP of a saved session's setup: the application of the opened folder, without a debugger and without a question, since the learner just asked for the sign-in.
 *
 * Why it exists: the page a learner signs in at comes from PHP, and its scripts can come from a dev server beside it. The checks are those of a page run ({@link planLaravelRun}), so a setup is refused for the same reasons.
 * Called by {@link startSavedSessionServer} before the adapter's start.
 * @param request - The opened repository, the Node that starts its Vite, the path the learner signs in at, and the signal that ends the setup.
 * @returns The plan with what starts and ends it.
 * @throws As {@link planLaravelRun}.
 * @example const page = await planLaravelSetupPage({ workspace: '/repo', node, signInPath: '/login', signal })
 */
export async function planLaravelSetupPage({
  workspace,
  node,
  signInPath,
  signal,
}: {
  workspace: string
  node: string
  signInPath: string
  signal: AbortSignal
}): Promise<LaravelSetupPage> {
  await removeLeftPhpRuns()
  const secrets = createPhpRunSecrets()
  const plan = await planLaravelRun({
    workspace,
    package: await resolveLaravelPackage(workspace, undefined),
    environment: buildPhpEnvironment(),
    secrets,
    readCodeLines: readPhpCodeLines,
    node,
    signal,
  })
  let server: LaravelServer | undefined
  return {
    plan,
    adapter: createLaravelAdapter(() => plan.scripts),
    serve: async ({ app, page }) => {
      if (!page) throw new Error('The adapter named no address for the page.')
      server = createLaravelServer({
        runId: 'setup',
        plan,
        origin: page.origin,
        secrets,
        vite: laravelViteHandleOf(app),
        events: NOBODY,
        citedSources: [],
      })
      await server.start(signal)
      const refusal = laravelEntryRefusal({
        entryPath: signInPath,
        answer: await server.answerOf(signInPath, signal),
        visitor: 'setup',
      })
      if (refusal) throw refusal
      return { origin: page.origin }
    },
    close: async (): Promise<void> => {
      const left = (await server?.stop())?.left
      if (left !== undefined)
        throw new Error(
          `PHP's web server is still running in process group ${left}, although Codebook sent it SIGTERM and SIGKILL. List it with "pgrep -l -g ${left}" in a terminal, and end it there.`,
        )
    },
  }
}
