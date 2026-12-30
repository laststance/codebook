import type { ExtensionStopContext } from '../chromeExtensionContracts'

/** The name of each context of an extension run's stop, as a sentence uses it. */
const CONTEXT_LABELS = new Map<string, string>(
  Object.entries({
    page: 'page',
    'service-worker': 'service worker',
    'content-script': 'content script',
    'api-server': 'API server',
  } satisfies Record<ExtensionStopContext, string>),
)

/**
 * Names the context of a stop for a learner: in the status bar, at a pause, in a replay's threads and in a refusal.
 * @param context - A context of the run, or the one that a saved history holds.
 * @returns The name; an unknown context as it stands.
 * @example extensionContextLabel('api-server') // => 'API server'
 */
export function extensionContextLabel(context: string): string {
  return CONTEXT_LABELS.get(context) ?? context
}
