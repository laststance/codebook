/** Gives the name a tab is saved under. */
export function nameOf(tab) {
  const name = tab?.title || tab?.url
  return name || 'Untitled'
}
