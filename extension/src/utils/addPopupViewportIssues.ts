import type { z } from 'zod'

/** The parts of a declaration that {@link addPopupViewportIssues} compares. */
interface PopupViewportDeclarationCheck {
  surface: { kind: 'popup' | 'page' | 'content-script' }
  viewport?: object
}

/**
 * Refuses a page size for a popup, which is as large as its own content makes it.
 * Called as a `superRefine` of {@link chromeExtensionConfigSchema}.
 * @param declaration - The parsed chrome-extension declaration.
 * @param context - Zod refinement context that receives the issue.
 * @example addPopupViewportIssues({ surface: { kind: 'popup' }, viewport: { width: 390, height: 844 } }, context) // one issue at viewport
 */
export function addPopupViewportIssues(
  { surface, viewport }: PopupViewportDeclarationCheck,
  context: z.RefinementCtx,
): void {
  if (surface.kind !== 'popup' || viewport === undefined) return
  context.addIssue({
    code: 'custom',
    path: ['viewport'],
    message:
      'a popup is as large as its own content makes it, so it takes no viewport: leave it out. To see its file at a size of your own, open it as a page, surface { kind: "page", path }',
  })
}
