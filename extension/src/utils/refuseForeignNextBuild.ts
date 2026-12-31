import { stat } from 'node:fs/promises'
import { join } from 'node:path'

import { nextRefusal } from '../nextRefusals'

import type { ResolvedNextPackage } from './resolveNextPackage'

/** What webpack, and Rspack in its place, writes into a build folder with the first page it builds. */
const WEBPACK_RUNTIME = 'server/webpack-runtime.js'
/** How much earlier than it was a file system can say that something was written: some keep whole seconds. */
const WRITE_TIME_STEP_MS = 1_000

/**
 * Refuses a run on Turbopack whose Next wrote another build than the one the run was prepared for: by another bundler, or into another folder.
 *
 * Why it exists: `next.config` is code, and one that could not be read before the start ({@link readNextSettings}) can still choose either. What Next prints is no proof: Next 16.5.3 prints "(Turbopack)" before it reads the configuration that turns it to webpack. The files are, as far as this start wrote them: up to Next 16.3 a start on Turbopack leaves the files of an earlier webpack build where they are, and each start of any version writes its lists of pages into `server` anew (measured with 15.5.9, 16.0.11 and 16.5.3).
 * Called by {@link ConfiguredBrowserRun} once the entry page answered, before the browser opens.
 * @param app - The settled application.
 * @param startedAtMs - When the run started Next: what is older belongs to another build.
 * @throws `NEXT_UNSUPPORTED_SETTING` with `details.reason` `other-bundler` or `other-build-folder`; nothing is thrown while Next has built no page yet, as for an entry behind sign-in.
 * @example await refuseForeignNextBuild(settled, startedAtMs) // throws for a next.config that deletes process.env.TURBOPACK
 */
export async function refuseForeignNextBuild(
  {
    packageRoot,
    buildFolder,
    nextBundler,
  }: Pick<ResolvedNextPackage, 'packageRoot' | 'buildFolder' | 'nextBundler'>,
  startedAtMs: number,
): Promise<void> {
  if (nextBundler?.bundler !== 'turbopack') return
  const isWrittenSince = (path: string, sinceMs: number): Promise<boolean> =>
    stat(join(packageRoot, buildFolder, path)).then(
      ({ mtimeMs }) => mtimeMs >= sinceMs,
      () => false,
    )
  // Both are judged in favor of the run where the time leaves a doubt.
  const [isServerWritten, isWebpackWritten] = await Promise.all([
    isWrittenSince('server', startedAtMs - WRITE_TIME_STEP_MS),
    isWrittenSince(WEBPACK_RUNTIME, startedAtMs),
  ])
  if (isWebpackWritten)
    throw foreignBuildRefusal(
      'other-bundler',
      'its next.config chose another bundler than Turbopack while it started',
    )
  if (!isServerWritten)
    throw foreignBuildRefusal(
      'other-build-folder',
      `it wrote its build elsewhere than in ${buildFolder}, where its settings put it`,
    )
}

/** Builds the refusal of {@link refuseForeignNextBuild}. @example foreignBuildRefusal('other-bundler', '…').details?.reason // => 'other-bundler' */
function foreignBuildRefusal(
  reason: 'other-bundler' | 'other-build-folder',
  what: string,
): Error {
  return nextRefusal(
    'NEXT_UNSUPPORTED_SETTING',
    `Codebook started this Next app on Turbopack, and ${what}. No stop could be proven against the source, so Codebook stopped the server before the browser opened.`,
    {
      details: { reason, sideEffects: 'unknown' },
      recovery:
        "Tell the learner what the message says about next.config, and let the learner choose: another page or project, or a local branch without that setting. Never edit next.config or any other project file, and do not retry the same project unchanged. Recovery: learner decision. The owned server answered Codebook's own request for the entry page and was stopped; no browser was opened and no input was sent. See codebook://help/repository-browser#NEXT_UNSUPPORTED_SETTING.",
    },
  )
}
