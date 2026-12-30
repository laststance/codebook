import type { z } from 'zod'

/** The parts of a declaration that {@link addPopupTabIssues} compares. */
interface PopupTabDeclarationCheck {
  surface: { kind: 'popup' | 'page' | 'content-script' }
  tab?: { pagePath?: string; title?: string }
}

/**
 * Refuses a `tab` that no popup opens over, and a title beside a page that has its own.
 * Called as a `superRefine` of {@link chromeExtensionConfigSchema}.
 * @param declaration - The parsed chrome-extension declaration.
 * @param context - Zod refinement context receiving one issue per invalid field.
 * @example addPopupTabIssues({ surface: { kind: 'popup' }, tab: { pagePath: 'pages/article.html' } }, context) // no issue; with surface.kind 'page' one at tab
 */
export function addPopupTabIssues(
  declaration: PopupTabDeclarationCheck,
  context: z.RefinementCtx,
): void {
  const { surface, tab } = declaration
  if (tab === undefined) return
  if (surface.kind !== 'popup')
    context.addIssue({
      code: 'custom',
      path: ['tab'],
      message:
        'tab is the page that a popup opens over; it needs surface.kind "popup"',
    })
  if (tab.pagePath !== undefined && tab.title !== undefined)
    context.addIssue({
      code: 'custom',
      path: ['tab', 'title'],
      message:
        'a page of the repository has its own title; title is for the page that Codebook makes when pagePath is left out',
    })
}
