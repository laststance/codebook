import type { z } from 'zod'

import type {
  ExtensionActionKind,
  ExtensionStopContext,
} from '../chromeExtensionContracts'

/** Minimal declaration shape inspected by {@link addContentScriptConfigIssues}. */
interface ContentScriptDeclarationCheck {
  surface: { kind: 'popup' | 'page' | 'content-script' }
  clicks: readonly { kind: ExtensionActionKind }[]
  stops: readonly {
    context: ExtensionStopContext
    afterClick?: number
  }[]
  observe: { kind: 'text' | 'storage' | 'popup' }
}

/**
 * Enforces cross-field rules between `surface.kind` and `clicks`, `stops`, and `observe` for `content-script` runs.
 * Why it exists: keeps `chromeExtensionConfigSchema` transform-free (for `z.toJSONSchema`) while refusing invalid combinations like `observe: { kind: 'popup' }` on a web host page, or `kind: 'reload'` or `kind: 'toolbar'` on a popup.
 * Called as a `superRefine` of {@link chromeExtensionConfigSchema}.
 * @param declaration - The parsed chrome-extension declaration.
 * @param context - Zod refinement context receiving one issue per invalid field.
 */
export function addContentScriptConfigIssues(
  declaration: ContentScriptDeclarationCheck,
  context: z.RefinementCtx,
): void {
  const isContentScript = declaration.surface.kind === 'content-script'
  declaration.stops.forEach((stop, index) => {
    if ((stop.afterClick ?? 0) > declaration.clicks.length)
      context.addIssue({
        code: 'custom',
        path: ['stops', index, 'afterClick'],
        message: `there are ${declaration.clicks.length} clicks; afterClick names one of them, or 0 for the opening`,
      })
  })
  if (isContentScript) {
    if (declaration.observe.kind === 'popup') {
      context.addIssue({
        code: 'custom',
        path: ['observe', 'kind'],
        message:
          'observe.kind "popup" is unavailable on a content-script surface; use "text" or "storage"',
      })
    }
    declaration.stops.forEach((stop, index) => {
      if (stop.context === 'page') {
        context.addIssue({
          code: 'custom',
          path: ['stops', index, 'context'],
          message:
            'a content-script surface supports stop context "content-script" or "service-worker", not "page"',
        })
      }
      if (stop.afterClick === 0) {
        context.addIssue({
          code: 'custom',
          path: ['stops', index, 'afterClick'],
          message:
            'the code that a content script runs at its opening is reached by a { kind: "reload" } action: name that action, 0 is not for this surface',
        })
      }
    })
    return
  }
  declaration.stops.forEach((stop, index) => {
    if (stop.context === 'content-script') {
      context.addIssue({
        code: 'custom',
        path: ['stops', index, 'context'],
        message:
          'stop context "content-script" requires surface.kind "content-script"',
      })
    }
  })
  declaration.clicks.forEach((click, index) => {
    // The button that opens a popup tells the extension nothing: its press is the opening of that popup.
    if (click.kind === 'toolbar' && declaration.surface.kind === 'popup')
      context.addIssue({
        code: 'custom',
        path: ['clicks', index, 'kind'],
        message:
          'action kind "toolbar" is for a button without a popup, on surface.kind "content-script" (a page of this computer) or "page" (a page of the extension); the popup of a run is opened by the button already',
      })
    if (click.kind === 'reload') {
      context.addIssue({
        code: 'custom',
        path: ['clicks', index, 'kind'],
        message: 'action kind "reload" requires surface.kind "content-script"',
      })
    }
  })
}
