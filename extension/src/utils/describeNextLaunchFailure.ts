import { describeNextDevPreparation } from './describeNextDevPreparation'
import type { NextBundler } from './devScriptBundlerOf'
import { nextDevArguments } from './nextDevArguments'
import { readNextDevPreparation } from './readNextDevPreparation'
import type { ResolvedNextPackage } from './resolveNextPackage'

/** What {@link describeNextLaunchFailure} needs about the run whose Next did not start or did not compile the page. */
type NextLaunchFailureFacts = {
  /** The run's Next app: its `package.json` holds the `dev` script, the Bun/Yarn lockfile search climbs from its package root up to the Git root, and it holds the run's bundler. */
  nextPackage: ResolvedNextPackage
  /** The `next` package version, when readable. */
  nextVersion?: string
  /** The port Codebook started Next on. */
  port: number
}

/**
 * Words what a learner needs beside a launch or compile failure of Next: the preparation Codebook skipped, the environment settings it did not apply from `scripts.dev`, and, where the run may have used another bundler than the application's own start, the reason, what to declare instead and the command Codebook ran.
 *
 * Why it exists: Codebook never runs the project's own `dev` script, so a skipped `prisma generate`, an unapplied environment setting or another bundler can be why the server did not start or the page did not compile. Called by the configured browser run for an uncoded launch failure and for `NEXT_ROUTE_NOT_COMPILED` in a workspace with a Pages folder; a refusal about settings, redirects or routes gets none of it.
 * @param facts - The Next app, the Next version and the port.
 * @returns
 * - the sentences of {@link describeNextDevPreparation} for the reading: the skipped or unread preparation, a counted pre script that may not run, and the environment settings Codebook does not apply, also for a `none` preparation that names some (`NODE_OPTIONS=… next dev`); none for a plain `next dev`
 * - then those of {@link otherBundlerSentences}
 * @example
 * await describeNextLaunchFailure({ nextPackage, nextVersion: '16.4.3', port: 3000 }) // a stop in proxy.ts kept the run on webpack
 * // => ["The dev script runs `next dev --turbopack`. Codebook still needs webpack here: the stop at proxy.ts:12 …", 'So the application is not at fault when it works with its own `next dev`. Put the stop …', 'Codebook ran Next 16.4.3 as `next dev --webpack --hostname localhost --port 3000`.']
 */
export async function describeNextLaunchFailure(
  facts: NextLaunchFailureFacts,
): Promise<string[]> {
  const { packageRoot, nextBundler } = facts.nextPackage
  return [
    // The reading is always described: a plain `next dev` gives no sentence, while a dev script that only sets environment settings (status `none`) still names the ones Codebook does not apply.
    ...describeNextDevPreparation(await readNextDevPreparation(packageRoot)),
    ...(nextBundler ? otherBundlerSentences(nextBundler, facts) : []),
  ]
}

/** Says that a run was not built, or may not have been built, as the application's author builds it, and the way to a run that is. Called by {@link describeNextLaunchFailure}; a run with the bundler of the application's own start needs no such sentence. */
function otherBundlerSentences(
  { reason, option, instead, isAssumed }: NextBundler,
  { nextVersion, port }: Omit<NextLaunchFailureFacts, 'nextPackage'>,
): string[] {
  if (instead === undefined && !isAssumed) return []
  const command = ['next', ...nextDevArguments(port, option)].join(' ')
  return [
    reason,
    `That can be why it failed: when the application works with its own \`next dev\`, it is not at fault.${instead ? ` ${instead}` : ''}`,
    `Codebook ran Next ${nextVersion ?? '(version unread)'} as \`${command}\`.`,
  ]
}
