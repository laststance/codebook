import type { z } from 'zod'

import { EXTENSION_SERVER_CONTEXT } from '../constants'

/** The parts of a declaration that {@link addExtensionServerIssues} compares. */
interface ExtensionServerDeclarationCheck {
  surface: { kind: 'popup' | 'page' | 'content-script' }
  apiServer?: object
  stops: readonly { context: string }[]
  seed: { storage?: Record<string, unknown>; secrets?: readonly string[] }
}

/**
 * Refuses a stop in a server that is not declared, a server beside a content script's page, and a typed value whose key is prepared as well or named twice.
 * Called as a `superRefine` of {@link chromeExtensionConfigSchema}.
 * @param declaration - The parsed chrome-extension declaration.
 * @param context - Zod refinement context receiving one issue per invalid field.
 * @example addExtensionServerIssues({ surface: { kind: 'popup' }, stops: [{ context: 'api-server' }], seed: {} }, context) // one issue at stops[0].context
 */
export function addExtensionServerIssues(
  { surface, apiServer, stops, seed }: ExtensionServerDeclarationCheck,
  context: z.RefinementCtx,
): void {
  if (apiServer !== undefined && surface.kind === 'content-script')
    context.addIssue({
      code: 'custom',
      path: ['apiServer'],
      message:
        'a content-script surface runs without a server of the extension; use a popup or a page',
    })
  for (const [index, stop] of stops.entries())
    if (stop.context === EXTENSION_SERVER_CONTEXT && apiServer === undefined)
      context.addIssue({
        code: 'custom',
        path: ['stops', index, 'context'],
        message:
          'a stop with context "api-server" needs apiServer, the server that Codebook starts',
      })
  const { secrets = [], storage = {} } = seed
  for (const [index, key] of secrets.entries())
    if (Object.hasOwn(storage, key) || secrets.indexOf(key) !== index)
      context.addIssue({
        code: 'custom',
        path: ['seed', 'secrets', index],
        message:
          'this key is prepared already; name it once, in seed.storage or in seed.secrets',
      })
}
