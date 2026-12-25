/**
 * Says in the run resource's `conditionNotes` that a declared condition was compared with a form field's live state.
 * Why it exists: `[value="…"]` in CSS asks for the HTML attribute, which does not change when somebody types, so the chat must know what a condition that held was compared with. Called by {@link ConfiguredBrowserRun} for every condition the page compared that way.
 * @param selector - The condition's selector.
 * @returns The sentence.
 * @example liveConditionNote('#new[value="Buy milk"]') // => 'The condition on #new[value="Buy milk"] was compared with what the form field holds now, not with its HTML attribute.'
 */
export function liveConditionNote(selector: string): string {
  return `The condition on ${selector} was compared with what the form field holds now, not with its HTML attribute.`
}

/**
 * Says in the run resource's `conditionNotes` that a `visible` condition held on a control the page itself draws with `opacity: 0`.
 * Why it exists: what the learner sees there is another element's drawing, so the chat must not say that the control itself is seen. Called by {@link ConfiguredBrowserRun} for every condition the page answered that way.
 * @param selector - The condition's selector.
 * @returns The sentence.
 * @example transparentConditionNote('.toggle') // => 'The control .toggle has opacity 0 …'
 */
export function transparentConditionNote(selector: string): string {
  return `The control ${selector} has opacity 0: what the learner sees there is another element's drawing. Its visible condition was judged by its box and, where the viewport shows it, by what a click at its middle meets.`
}
