import {
  ATTRIBUTE_ENTIRE_VALUE_HINT,
  ATTRIBUTE_VALUE_BEFORE_INPUT_HINT,
  CLICK_TARGET_MISSING_HINT,
  CLICK_TARGET_MISSING_REMEDY_HINT,
  CLICK_TARGET_OBSCURED_HINT,
  TEXT_BESIDE_OTHER_TEXT_AFTER_HINT,
  TEXT_BESIDE_OTHER_TEXT_BEFORE_HINT,
  TEXT_CONDITION_RULE_HINT,
} from '../constants'
import type {
  ConfiguredDomFailure,
  RepositoryCondition,
} from '../repositoryConfigSchemas'
import type { PageSize } from '../runtimeSupport/utils/pageMetricsOf'

import { hiddenControlHint } from './hiddenControlHint'

type ConditionPhase = 'before' | 'after'

/**
 * Tells the editor agent how to correct a declared DOM condition that timed out, called by {@link ConfiguredBrowserRun} when it composes the timeout text of before and after conditions.
 * The agent cannot see the page, so the hint names the comparison rule and the fix instead of any page value.
 * @param phase - Whether the condition guards the input (`before`) or proves the result (`after`).
 * @param condition - The declared condition that failed; `undefined` when the click target itself failed.
 * @param failure - The failure the page reported for that condition.
 * @param pageSize - The size of the page, given for the control of an operation alone.
 * @returns
 * - `text-mismatch` of a selector that matched several elements: the text rule, then how many matched, that none reads the expected text, the rule that one of them must, and what to correct
 * - `text-mismatch`: the text rule, followed for `surrounding-text` by the fix that fits the phase
 * - `attribute-mismatch` on a declared attribute condition: the before-input sentence for a before `value`, the entire-value sentence otherwise
 * - `click-target-missing`: that the action selector matched nothing, how many controls the page holds when the page reported it, and what to read
 * - `click-target-obscured`: that another element takes the click, and which element to name
 * - `click-target-not-visible` of an operation: that the control exists, the size of the page, and how to take another
 * - Every other failure: `''`
 * @example
 * configuredConditionHint('before', { kind: 'text', selector: 'button', equals: 'Log in' }, { reason: 'text-mismatch' })
 * // => " A text condition compares the element's whole textContent, trimmed and with whitespace runs collapsed; …"
 * configuredConditionHint('before', { kind: 'visible', selector: 'h1' }, { reason: 'not-visible' }) // => ''
 */
export function configuredConditionHint(
  phase: ConditionPhase,
  condition: RepositoryCondition | undefined,
  failure: ConfiguredDomFailure,
  pageSize?: PageSize,
): string {
  if (failure.reason === 'text-mismatch')
    return textConditionHint(phase, failure)
  if (failure.reason === 'attribute-mismatch')
    return attributeConditionHint(phase, condition)
  if (failure.reason === 'click-target-missing')
    return clickTargetMissingHint(failure.candidates)
  if (failure.reason === 'click-target-obscured')
    return CLICK_TARGET_OBSCURED_HINT
  if (failure.reason === 'click-target-not-visible')
    return hiddenControlHint(pageSize)
  return ''
}

/** A before condition may fall back to visibility; an after condition is the result proof and keeps its text. */
const TEXT_BESIDE_OTHER_TEXT_HINT_BY_PHASE: Record<ConditionPhase, string> = {
  before: TEXT_BESIDE_OTHER_TEXT_BEFORE_HINT,
  after: TEXT_BESIDE_OTHER_TEXT_AFTER_HINT,
}
/** A `value` attribute cannot hold before `initialInputs` are inserted; after the input it is compared like every other attribute. */
const VALUE_ATTRIBUTE_HINT_BY_PHASE: Record<ConditionPhase, string> = {
  before: ATTRIBUTE_VALUE_BEFORE_INPUT_HINT,
  after: ATTRIBUTE_ENTIRE_VALUE_HINT,
}

/**
 * Words the hint of a text mismatch for {@link configuredConditionHint}: the rule, then what the page reported about the relation.
 * @param phase - Whether the condition guards the input or proves the result.
 * @param failure - The text mismatch the page reported.
 * @returns
 * - Several matched elements: the rule and the sentence of {@link severalElementsTextHint}
 * - One element that holds the expected text beside other text: the rule and the phase's fix
 * - Otherwise: the rule alone
 * @example
 * textConditionHint('after', { reason: 'text-mismatch', matchedElements: 3 }) // => ' A text condition compares … Here the selector matched 3 elements …'
 */
function textConditionHint(
  phase: ConditionPhase,
  failure: Extract<ConfiguredDomFailure, { reason: 'text-mismatch' }>,
): string {
  if (failure.matchedElements !== undefined)
    return (
      TEXT_CONDITION_RULE_HINT +
      severalElementsTextHint(failure.matchedElements)
    )
  if (failure.textDifference !== 'surrounding-text')
    return TEXT_CONDITION_RULE_HINT
  return TEXT_CONDITION_RULE_HINT + TEXT_BESIDE_OTHER_TEXT_HINT_BY_PHASE[phase]
}

/**
 * Says that a text condition's selector matched several elements and none of them reads the expected text, with the count, for {@link configuredConditionHint}; the agent cannot see the page, so the sentence gives the rule and the fix instead of any page text.
 * @param matchedElements - How many elements the selector matched (two or more).
 * @returns One sentence that begins with a space, as every hint does.
 * @example
 * severalElementsTextHint(3)
 * // => ' Here the selector matched 3 elements and none of them reads the expected text; a text condition holds when one of them does, so correct the expected text or choose a selector that matches the element that shows it.'
 */
function severalElementsTextHint(matchedElements: number): string {
  return ` Here the selector matched ${matchedElements} elements and none of them reads the expected text; a text condition holds when one of them does, so correct the expected text or choose a selector that matches the element that shows it.`
}

/** Picks the attribute sentence; a mismatch reported for a condition that is not an attribute condition gets none. */
function attributeConditionHint(
  phase: ConditionPhase,
  condition: RepositoryCondition | undefined,
): string {
  if (condition?.kind !== 'attribute') return ''
  return condition.attribute === 'value'
    ? VALUE_ATTRIBUTE_HINT_BY_PHASE[phase]
    : ATTRIBUTE_ENTIRE_VALUE_HINT
}

/** Says that the action selector matched nothing and, when the page counted them, how many controls it holds, so the agent can tell a wrong selector from a wrong page. */
function clickTargetMissingHint(
  candidates: Extract<
    ConfiguredDomFailure,
    { reason: 'click-target-missing' }
  >['candidates'],
): string {
  const counts = candidates
    ? ` The page holds ${candidates.button} button, ${candidates.link} link and ${candidates.field} form field elements.`
    : ''
  return CLICK_TARGET_MISSING_HINT + counts + CLICK_TARGET_MISSING_REMEDY_HINT
}
