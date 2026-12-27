/**
 * Gives an element of the keyboard help an id no element of the page carries: the id it has, or that id with a number. Called for the dialog's heading ({@link installShortcutHelp}) and for the tooltip ({@link installShortcutTooltip}) before either is added to the page.
 * A reference by id finds the first element of the page with that id, which would be the page's own element, not the help's: a Wiki page published before the publisher kept such ids apart can hold one.
 * Written into a page as its source text, so it uses only its parameter and the page's globals.
 * @param element - The element, already given the id it wants and not yet in the page.
 * @example keepIdFree(heading) // 'shortcut-title' stays, or becomes 'shortcut-title-2' on a page whose content carries it
 */
export function keepIdFree(element: HTMLElement): void {
  const wanted = element.id
  for (let count = 2; document.querySelector('#' + element.id); count += 1)
    element.id = wanted + '-' + count
}
