import type { NextBundler } from './devScriptBundlerOf'
import { nextBundlerOfApp } from './nextBundlerOf'
import type { ResolvedNextPackage } from './resolveNextPackage'

/**
 * Adds the bundler of a Next application to what `codebook_status` says of its installation, from its files alone.
 *
 * Why it exists: a chat reads it before it declares a run, and reads the same reason as in the run's resource. Called by {@link readNextReadiness} for the root and by {@link readNextPackageReadiness} for each application below it.
 * @param app - The resolved application.
 * @param installation - Its installed Next.
 * @returns The installation with `nextBundler`: the bundler a run starts with unless it declares a form that still needs webpack, and why.
 * @example (await readNextBundlerReadiness(rootNextPackage('/repo'), installation)).nextBundler // => { bundler: 'turbopack', reason: 'The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself.' }
 */
export async function readNextBundlerReadiness<
  Installation extends { version?: string },
>(
  app: ResolvedNextPackage,
  installation: Installation,
): Promise<
  Installation & { nextBundler: Pick<NextBundler, 'bundler' | 'reason'> }
> {
  const { bundler, reason } = await nextBundlerOfApp(app, installation.version)
  return { ...installation, nextBundler: { bundler, reason } }
}
