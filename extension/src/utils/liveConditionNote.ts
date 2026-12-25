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
