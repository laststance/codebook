import type { z } from 'zod'

/** The `params.reason` an issue carries when a built extension's stop path lies inside `node_modules`; {@link parseChromeExtensionConfiguration} turns it into `EXTENSION_BUILD_UNSUPPORTED`. */
export const STOP_OUTSIDE_PROJECT_REASON = 'stop-outside-project'

/** The part of a chrome-extension declaration this refinement reads. */
interface DeclarationUnderCheck {
  adapter: string
  build?: unknown
  stops: readonly { path: string }[]
}

/**
 * Refuses what does not fit the adapters that build: a `build` without the adapter that reads it (or that adapter without its `build`), and a stop whose source path has a `node_modules` segment, so a dependency is never a stop's own source.
 * Called as a `superRefine` of {@link chromeExtensionConfigSchema}; an unpacked extension's stops are files of its folder and keep their own rules.
 * @param declaration - The declaration after the shape checks.
 * @param context - The refinement context that receives one issue per offending stop.
 * @example
 * // stops: [{ path: 'node_modules/lib/index.js' }] => issue at ['stops', 0, 'path']
 */
export function addExtensionBuildIssues(
  declaration: DeclarationUnderCheck,
  context: z.RefinementCtx,
): void {
  const needsBuild = declaration.adapter === 'project-build'
  if (needsBuild !== (declaration.build !== undefined))
    context.addIssue({
      code: 'custom',
      path: ['build'],
      message: needsBuild
        ? 'the project-build adapter needs build: { folder } with the folder the build writes'
        : 'build belongs to the project-build adapter',
    })
  if (declaration.adapter === 'chrome-mv3-unpacked') return
  declaration.stops.forEach((stop, index) => {
    // Any segment counts, in either separator style.
    if (!stop.path.split(/[\\/]/).includes('node_modules')) return
    context.addIssue({
      code: 'custom',
      path: ['stops', index, 'path'],
      message:
        'a stop of a built extension must be a source file of the repository, outside node_modules',
      params: { reason: STOP_OUTSIDE_PROJECT_REASON },
    })
  })
}
