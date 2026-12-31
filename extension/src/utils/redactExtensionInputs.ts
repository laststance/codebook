import type { ChromeExtensionConfiguration } from '../chromeExtensionConfigSchemas'

import {
  redactPreparedTexts,
  type PreparedTextState,
} from './redactPreparedTexts'
import { shownActionTitles } from './shownActionTitles'

type DeclaredAction = ChromeExtensionConfiguration['clicks'][number]

/** One action with its declared texts redacted: a `text` action's own text, or each input typed before a pointer click; any other action holds no text. */
function redactAction(
  action: DeclaredAction,
  states: readonly (PreparedTextState | undefined)[],
  form: 'canonical' | 'view',
): DeclaredAction {
  if (action.kind === 'text') {
    const [redacted] = redactPreparedTexts([action], states, form)
    return redacted ?? action
  }
  if (!('inputs' in action) || action.inputs === undefined) return action
  return { ...action, inputs: redactPreparedTexts(action.inputs, states, form) }
}

/**
 * Gives a Chrome extension declaration with the text of each `text` action and of each click's inputs redacted for one form, also where the title of its action repeats it.
 *
 * Why it exists: the declaration is served in the manifest resource, so a password typed by an action needs the same masking as a repository-browser prepared text. Called by the study service for the manifest resource and the configuration hash.
 * @param configuration - The validated declaration with the learner-declared texts.
 * @param states - The state of each action's texts by action then text (zero-based; a `text` action has one), as the run's view reports.
 * @param form - `canonical` (hashed; every text not known plain is masked) or `view` (manifest resource; `[pending]` until typed).
 * @returns A copy with each input text replaced, and the mask for it in the title until its field is known to be plain; clicks without inputs are unchanged.
 * @example
 * redactExtensionInputs(configuration, [['secret']], 'view').clicks[0]?.inputs?.[0]?.text // => '[masked]'
 */
export function redactExtensionInputs(
  configuration: ChromeExtensionConfiguration,
  states: readonly (readonly (PreparedTextState | undefined)[])[],
  form: 'canonical' | 'view',
): ChromeExtensionConfiguration {
  const titles = shownActionTitles(configuration.clicks, states)
  return {
    ...configuration,
    clicks: configuration.clicks.map((click, clickIndex) => ({
      ...redactAction(click, states[clickIndex] ?? [], form),
      title: titles[clickIndex] ?? click.title,
    })),
  }
}
