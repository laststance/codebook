import { StudyError } from '../errors'

import type { NextBundler } from './devScriptBundlerOf'
import { nextBundlerOfApp } from './nextBundlerOf'
import type { ResolvedNextPackage } from './resolveNextPackage'

/** What `codebook_status` says of the installed Next before its bundler is known. */
type InstalledNext = { ready: boolean; version?: string; missing: string[] }

/**
 * Adds the bundler of a Next application to what `codebook_status` says of its installation, from its files alone.
 *
 * Why it exists: a chat reads it before it declares a run, and reads the same reason as in the run's resource. Called by {@link readNextReadiness} for the root and by {@link readNextPackageReadiness} for each application below it.
 * @param app - The resolved application.
 * @param installation - Its installed Next.
 * @returns The installation with `nextBundler`: the bundler a run starts with unless it declares a form that still needs webpack, and why. An application that needs webpack itself and whose Next takes none is not ready; the refusal's sentence joins `missing`.
 * @example (await readNextBundlerReadiness(rootNextPackage('/repo'), installation)).nextBundler // => { bundler: 'turbopack', reason: 'The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself.' }
 */
export async function readNextBundlerReadiness<
  Installation extends InstalledNext,
>(
  app: ResolvedNextPackage,
  installation: Installation,
): Promise<
  Installation & { nextBundler?: Pick<NextBundler, 'bundler' | 'reason'> }
> {
  try {
    const { bundler, reason } = await nextBundlerOfApp(
      app,
      installation.version,
    )
    return { ...installation, nextBundler: { bundler, reason } }
  } catch (error) {
    if (!(error instanceof StudyError)) throw error
    return {
      ...installation,
      ready: false,
      missing: [...installation.missing, error.message],
    }
  }
}
