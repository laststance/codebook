/** Names a page as the list of links shows it. */
export function nameOf(tab: { title?: string } | undefined): string {
  return tab?.title?.trim() || 'A page without a title'
}
