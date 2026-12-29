/** Gives the name a tab is saved under. */
export function nameOf(tab) {
  return tab?.title || tab?.url || 'Untitled'
}
