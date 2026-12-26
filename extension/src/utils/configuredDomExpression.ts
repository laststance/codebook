import type { RepositoryConfiguration } from '../repositoryConfigSchemas'

import {
  type classifySecretControl,
  secretControlExpression,
} from './classifySecretControl'
import {
  livePropertySelector,
  type LiveSelectorBranch,
} from './livePropertySelector'
import { pointerAtMiddleOf } from './pointerAtMiddleOf'

/**
 * Serializes declared DOM conditions as data for owned runtime evaluation; callers receive no executable expression slot.
 * A condition whose selector compares `value`, `checked` or `selected` goes with its live reading ({@link livePropertySelector}), and the answer then lists in `liveConditions` which conditions met a form field and were compared with what it holds.
 * @param conditions - The declared conditions of one phase.
 * @param selector - The click target's selector, before input only.
 * @param reading - `attributes` to read such a selector as CSS does, by the HTML attribute.
 * @returns The expression.
 * @example configuredDomExpression(configuration.action.before, configuration.action.selector)
 */
export function configuredDomExpression(
  conditions: RepositoryConfiguration['action']['before'],
  selector?: string,
  reading: 'live' | 'attributes' = 'live',
): string {
  const parameters = `${JSON.stringify(conditions)},${JSON.stringify(selector) ?? 'undefined'}`
  const liveSelectors = conditions.map((condition) =>
    reading === 'live' ? livePropertySelector(condition.selector) : undefined,
  )
  // Only a condition that names a live state is selected another way, so every other read stays as it was.
  if (!liveSelectors.some(Boolean))
    return `(${inspectDom.toString()})(${parameters},${selectAsWritten.toString()},${pointerAtMiddleOf.toString()})`
  return `((liveConditions) => {
  const select = (${liveSelection.toString()})(${JSON.stringify(liveSelectors.map((branches) => branches ?? null))},${selectAsWritten.toString()},${matchesLiveValues.toString()},${secretControlExpression()},liveConditions)
  const answer = (${inspectDom.toString()})(${parameters},select,${pointerAtMiddleOf.toString()})
  return liveConditions.length ? { ...answer, liveConditions } : answer
})([])`
}

/** Finds the elements a selector matches in the page, as CSS reads it; `undefined` for a selector the page refuses. Serialized by {@link configuredDomExpression}. @example selectAsWritten('button')?.length // => 2 */
function selectAsWritten(selector: string) {
  try {
    return document.querySelectorAll(selector)
  } catch {
    return undefined
  }
}

/**
 * Tells inside the page whether an element meets the value comparisons of one selector part, serialized by {@link configuredDomExpression} and called by {@link liveSelection}.
 * An editable field is compared with the value it holds now; every other element with its attribute, which is what the page shows. So is a control that reads as a secret by {@link classifySecretControl}: what the learner typed there is never read, or a chat could find it out from which condition holds.
 * @param element - A candidate the rest of the part matched.
 * @param tests - The comparisons ({@link LiveSelectorBranch}).
 * @param secretReasonOf - {@link classifySecretControl}, as the page has it.
 * @returns Whether all hold, and whether a live value was compared.
 * @example matchesLiveValues(document.querySelector('#new'), [{ operator: '=', expected: 'Buy milk', ignoresCase: false, isNegated: false }], classifySecretControl) // => { holds: true, isLive: true }
 */
function matchesLiveValues(
  element: Element,
  tests: LiveSelectorBranch['values'],
  secretReasonOf: typeof classifySecretControl,
) {
  const attributeOf = (name: string) => element.getAttribute(name) ?? ''
  // The controls whose value the learner edits: their attribute keeps the first value only. A secret one is told apart before its value is read.
  const holdsOpenText = () =>
    element.matches(
      'textarea,select,input:not([type=password],[type=hidden],[type=checkbox],[type=radio],[type=file],[type=submit],[type=image],[type=reset],[type=button])',
    ) &&
    !secretReasonOf({
      type: 'type' in element ? String(element.type) : '',
      name: attributeOf('name'),
      id: attributeOf('id'),
      autocomplete: attributeOf('autocomplete'),
    })
  const isEditable = holdsOpenText()
  const value =
    isEditable && 'value' in element
      ? String(element.value)
      : element.getAttribute('value')
  // As in CSS, a comparison with an empty part of a text matches nothing.
  const comparisons: Record<string, (actual: string, part: string) => boolean> =
    {
      '=': (actual, part) => actual === part,
      '|=': (actual, part) => actual === part || actual.startsWith(`${part}-`),
      '^=': (actual, part) => part !== '' && actual.startsWith(part),
      '$=': (actual, part) => part !== '' && actual.endsWith(part),
      '*=': (actual, part) => part !== '' && actual.includes(part),
      '~=': (actual, part) => part !== '' && actual.split(/\s+/).includes(part),
    }
  const holds = tests.every((test) => {
    const cased = (text: string) =>
      test.ignoresCase ? text.toLowerCase() : text
    const isMet =
      value !== null &&
      comparisons[test.operator]!(cased(value), cased(test.expected))
    return isMet !== test.isNegated
  })
  return { holds, isLive: isEditable && tests.length > 0 }
}

/**
 * Gives inside the page the selection {@link inspectDom} uses when a condition names a live state; serialized by {@link configuredDomExpression}.
 * @param liveSelectors - The live reading of each condition's selector ({@link livePropertySelector}); `null` for one read as written.
 * @param selectPlain - {@link selectAsWritten}.
 * @param matches - {@link matchesLiveValues}.
 * @param secretReasonOf - {@link classifySecretControl}, as the page has it.
 * @param liveConditions - Gains the index of each condition that was compared with a field's live state.
 * @returns The selection: the elements of every comma-separated part whose live values hold; `undefined` for a selector the page refuses as written.
 * @example liveSelection([[{ selector: '#new', values, readsState: false }]], selectAsWritten, matchesLiveValues, classifySecretControl, [])('#new[value="Buy milk"]', 0)?.length // => 1
 */
function liveSelection(
  liveSelectors: readonly (readonly LiveSelectorBranch[] | null)[],
  selectPlain: typeof selectAsWritten,
  matches: typeof matchesLiveValues,
  secretReasonOf: typeof classifySecretControl,
  liveConditions: number[],
) {
  return (selector: string, conditionIndex = -1) => {
    // The page judges the selector as written first: one with an empty or unfinished part stays invalid, so no part can widen into every element.
    const asWritten = selectPlain(selector)
    const branches = liveSelectors[conditionIndex]
    if (!branches || !asWritten) return asWritten
    let isLive = branches.some((branch) => branch.readsState)
    const found = branches.map((branch) => {
      const candidates = selectPlain(branch.selector)
      return (
        candidates &&
        Array.from(candidates).filter((candidate) => {
          const match = matches(candidate, branch.values, secretReasonOf)
          isLive ||= match.isLive
          return match.holds
        })
      )
    })
    if (isLive) liveConditions.push(conditionIndex)
    // One refused part refuses the whole selector, as in CSS; an element two parts match counts once.
    return found.includes(undefined)
      ? undefined
      : [...new Set(found.flatMap((elements) => elements ?? []))]
  }
}

/**
 * Evaluates the declared DOM conditions and an optional hittable click center inside the owned page, for every read of before and after conditions by {@link ConfiguredBrowserRun}; it only reads the page (the click step scrolls with {@link configuredScrollExpression}), and it is serialized with `toString()`, so everything it calls is declared inside it.
 * Text is compared on textContent trimmed with whitespace runs collapsed, attributes exactly; a selector's comparison of `value`, `checked` or `selected` is made with what the form field holds now (the `value` of a control that reads as a secret stays the attribute, so a condition cannot probe it). A `text` condition holds when one of the elements its selector matches reads the expected text; a `visible` or `attribute` condition and the click target need exactly one element.
 * @param conditions - The declared conditions of one phase.
 * @param selector - The click target's selector, before input only.
 * @param select - Finds the elements a selector matches, for the condition at an index or for the click target; `undefined` for a selector the page refuses ({@link selectAsWritten}, {@link liveSelection}).
 * @param pointerAt - {@link pointerAtMiddleOf}, as the page has it.
 * @returns Counts and reasons only, never page text or attribute values:
 * - Every condition holds: `ready: true`, the click center when a selector was given and that center lies inside the viewport (a target outside it holds without a center, since the hit test reads viewport points only), and `textReadings` when a text condition's selector matched several elements (how many matched and how many read the text)
 * - Otherwise: `ready: false` and the first failure; a text condition whose several matched elements all read other text fails as `text-mismatch` with `matchedElements`
 * @example
 * inspectDom([{ kind: 'visible', selector: 'button' }], 'button', selectAsWritten).ready // => true
 * inspectDom([{ kind: 'text', selector: 'p', equals: 'Invalid credentials' }], undefined, selectAsWritten) // => { ready: true, textReadings: [{ conditionIndex: 0, matchedElements: 3, readingElements: 1 }] } for three paragraphs, one of which reads it
 */
function inspectDom(
  conditions: RepositoryConfiguration['action']['before'],
  selector: string | undefined,
  select: (
    selector: string,
    conditionIndex?: number,
  ) => ArrayLike<Element> | undefined,
  pointerAt: typeof pointerAtMiddleOf,
) {
  const hasShownBox = (element: Element) => {
    const rect = element.getBoundingClientRect(),
      style = getComputedStyle(element)
    return (
      element.isConnected &&
      rect.width > 0 &&
      rect.height > 0 &&
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      style.visibility !== 'collapse'
    )
  }
  const isTransparent = (element: Element) =>
    getComputedStyle(element).opacity === '0'
  const isDisabled = (element: Element) =>
    element.matches(':disabled') ||
    element.getAttribute('aria-disabled') === 'true'
  // A control the page draws by other means (a check box with opacity 0 under a drawn circle) is there for the learner when a pointer at its middle operates it; a transparent text or message is not shown to anybody.
  const isOperableControl = (element: Element) =>
    element.matches(
      'a[href],button,input,select,textarea,summary,[role="button"],[role="checkbox"],[role="link"],[role="menuitem"],[role="option"],[role="radio"],[role="switch"],[role="tab"],[contenteditable]:not([contenteditable="false"])',
    ) &&
    !isDisabled(element) &&
    pointerAt(element).meets !== 'other'
  // The conditions that held on such a transparent control, so the run can say so.
  const transparentConditions: number[] = []
  const isVisible = (element: Element, conditionIndex: number) => {
    if (!hasShownBox(element)) return false
    if (!isTransparent(element)) return true
    if (!isOperableControl(element)) return false
    transparentConditions.push(conditionIndex)
    return true
  }
  // Text is compared on textContent, on both sides: whitespace runs collapse to one space and both ends are trimmed. Child texts join without a space, and CSS white-space, zero-width spaces and soft hyphens are not applied.
  const collapseWhitespace = (value: string | null) =>
    (value ?? '').replace(/\s+/g, ' ').trim()
  // The declared text stands as whole words in the element's text: no letter or digit touches it on either side ("Log in" in "Log in to Acme", never in "Log into Acme").
  const holdsAsWords = (elementText: string, expectedText: string) =>
    new RegExp(
      `(?<![\\p{L}\\p{N}])${expectedText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
      'u',
    ).test(elementText)
  /** Why a condition or the click target does not hold: its reason, and counts only, never page text or attribute values. */
  type DomFailure = {
    reason: string
    textDifference?: 'surrounding-text'
    matchedElements?: number
  }
  type Condition = (typeof conditions)[number]
  const textFailure = (
    element: Element,
    declaredText: string,
  ): DomFailure | undefined => {
    const elementText = collapseWhitespace(element.textContent),
      expectedText = collapseWhitespace(declaredText)
    if (elementText === expectedText) return undefined
    // Name only the relation to the declared literal: the element holds it, as whole words, beside other text.
    return expectedText && holdsAsWords(elementText, expectedText)
      ? { reason: 'text-mismatch', textDifference: 'surrounding-text' }
      : { reason: 'text-mismatch' }
  }
  // Text conditions that held on one of several matched elements, as counts only.
  const textReadings: {
    conditionIndex: number
    matchedElements: number
    readingElements: number
  }[] = []
  // A text condition whose selector matches several elements holds when one of them reads the expected text.
  const sharedTextFailure = (
    declaredText: string,
    conditionIndex: number,
    elements: ArrayLike<Element>,
  ): DomFailure | undefined => {
    const expectedText = collapseWhitespace(declaredText),
      matchedElements = elements.length
    const readingElements = Array.from(elements).filter(
      (candidate) => collapseWhitespace(candidate.textContent) === expectedText,
    ).length
    if (readingElements === 0)
      return { reason: 'text-mismatch', matchedElements }
    textReadings.push({ conditionIndex, matchedElements, readingElements })
    return undefined
  }
  const failureUnless = (
    holds: boolean,
    reason: string,
  ): DomFailure | undefined => (holds ? undefined : { reason })
  // What a condition asks of the one element its selector matches.
  const elementFailure = (
    condition: Condition,
    conditionIndex: number,
    element: Element,
  ): DomFailure | undefined => {
    if (condition.kind === 'text') return textFailure(element, condition.equals)
    if (condition.kind === 'visible')
      return failureUnless(isVisible(element, conditionIndex), 'not-visible')
    return failureUnless(
      element.getAttribute(condition.attribute) === condition.equals,
      'attribute-mismatch',
    )
  }
  const matchedFailure = (
    condition: Condition,
    conditionIndex: number,
    elements: ArrayLike<Element>,
  ): DomFailure | undefined => {
    if (elements.length === 1)
      return elementFailure(condition, conditionIndex, elements[0]!)
    return condition.kind === 'text'
      ? sharedTextFailure(condition.equals, conditionIndex, elements)
      : { reason: 'selector-not-unique' }
  }
  const conditionFailure = (
    condition: Condition,
    conditionIndex: number,
  ): DomFailure | undefined => {
    const elements = select(condition.selector, conditionIndex)
    if (!elements) return { reason: 'invalid-selector' }
    return elements.length === 0
      ? { reason: 'selector-missing' }
      : matchedFailure(condition, conditionIndex, elements)
  }
  for (const [conditionIndex, condition] of conditions.entries()) {
    const failure = conditionFailure(condition, conditionIndex)
    if (failure)
      return { ready: false, failure: { conditionIndex, ...failure } }
  }
  // Every condition holds: the readings and the transparent controls are named only when there are any.
  const heldAnswer = (point: { x?: number; y?: number } = {}) => ({
    ready: true,
    ...point,
    ...(textReadings.length ? { textReadings } : {}),
    ...(transparentConditions.length ? { transparentConditions } : {}),
  })
  // The selector matched nothing: say how many controls the page has, as counts only, so the agent learns whether the page is the expected one.
  const missingTarget = () => ({
    reason: 'click-target-missing',
    candidates: {
      button: document.querySelectorAll(
        'button,[role="button"],input[type="submit"],input[type="button"]',
      ).length,
      link: document.querySelectorAll('a[href]').length,
      field: document.querySelectorAll('input,select,textarea').length,
    },
  })
  const matchedTargetFailure = (elements: ArrayLike<Element>) =>
    elements.length === 0
      ? missingTarget()
      : failureUnless(elements.length === 1, 'click-target-not-unique')
  // Whether a pointer at the target's middle reaches it. A centre outside the viewport cannot be hit-tested where it lies (a button below the fold would read as obscured): the target holds without a point, and the click step scrolls it into view before it reads the point.
  const hitAnswer = (element: Element) => {
    const { x, y, meets } = pointerAt(element)
    if (meets === 'outside') return heldAnswer()
    return meets === 'other'
      ? { ready: false, failure: { reason: 'click-target-obscured' } }
      : heldAnswer({ x, y })
  }
  // The target's own opacity says nothing: whether a click reaches it is what the hit test answers.
  const operableTargetAnswer = (element: Element) => {
    const failure =
      failureUnless(hasShownBox(element), 'click-target-not-visible') ??
      failureUnless(!isDisabled(element), 'click-target-disabled')
    return failure ? { ready: false, failure } : hitAnswer(element)
  }
  const targetAnswer = (targetSelector: string) => {
    const elements = select(targetSelector)
    if (!elements)
      return { ready: false, failure: { reason: 'invalid-selector' } }
    const failure = matchedTargetFailure(elements)
    return failure
      ? { ready: false, failure }
      : operableTargetAnswer(elements[0]!)
  }
  return selector === undefined ? heldAnswer() : targetAnswer(selector)
}
