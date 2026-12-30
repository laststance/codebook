import type { z } from 'zod'

/** The parts of a declaration that {@link addOpeningOnlyIssues} compares. */
interface OpeningOnlyDeclarationCheck {
  surface: { kind: 'popup' | 'page' | 'content-script' }
  clicks: readonly unknown[]
  stops: readonly { afterClick?: number }[]
}

/**
 * Checks a run without an action: it is about what the popup or page does as it opens, so each of its stops has to stand there.
 *
 * Why it exists: a stop that waits for a first action would never pause, and a content script's own opening is reached by a reload. Called as a `superRefine` of {@link chromeExtensionConfigSchema}.
 * @param declaration - The parsed chrome-extension declaration.
 * @param context - Zod refinement context receiving one issue per invalid field.
 * @example addOpeningOnlyIssues({ surface: { kind: 'popup' }, clicks: [], stops: [{ afterClick: 0 }] }, context) // no issue; without the 0 one at stops[0].afterClick
 */
export function addOpeningOnlyIssues(
  { surface, clicks, stops }: OpeningOnlyDeclarationCheck,
  context: z.RefinementCtx,
): void {
  if (clicks.length > 0) return
  if (surface.kind === 'content-script')
    return void context.addIssue({
      code: 'custom',
      path: ['clicks'],
      message:
        'a content-script surface needs an action; { kind: "reload" } runs its code from the start',
    })
  for (const [index, { afterClick }] of stops.entries())
    // One that names a click is refused beside the number of clicks.
    if (afterClick === undefined)
      context.addIssue({
        code: 'custom',
        path: ['stops', index, 'afterClick'],
        message:
          'without clicks the run is about the opening alone; this stop needs afterClick 0',
      })
}
