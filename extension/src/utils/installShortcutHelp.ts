import type { SavedStudyProfile } from '../nodeHistoryRepository'

import type { installShortcutKey } from './installShortcutKey'
import type { installShortcutTooltip } from './installShortcutTooltip'
import type { keepIdFree } from './keepIdFree'

/** One shortcut, as the lists and the tooltip of a page name it. */
export interface ShortcutHelpEntry {
  action: string
  /** The keys, each other way apart by ` / `. */
  keys: string
  context: string
  /** The control the keys act on; the page's list names the shortcut only while one of these is shown and enabled. */
  selector?: string
  /** What has to be open for the keys to act: a replay of one of these profiles, or a study that is no replay; without it they act in every one. */
  during?: readonly (SavedStudyProfile | 'study')[]
}

/**
 * Installs a page's own Keyboard shortcuts list, a searchable dialog, for the pages that have room for it: the Study pane and the Learning summary ({@link studyHtml}), and the served Wiki ({@link startDeepWikiReader}). The other pages ask the editor for its list ({@link installShortcutRequest}).
 * The dialog is named by its heading and a control is described by the tooltip, both through an id that no element of the page carries ({@link keepIdFree}).
 * The line that says a search matched nothing is a status region that stays in the dialog, rendered and empty, while the search has matches: its sentence is then a change of a region that exists, which a screen reader announces. It is never taken out with `hidden`.
 * Written into a page as its source text ({@link shortcutHelpScript}), so it uses only its parameters and the page's globals.
 * @param entries - The shortcuts of the page; one with a selector is listed only while a control it names is shown and enabled.
 * @param rootSelector - The part of the page that must be shown for the list to open.
 * @param parts - The page functions it is built from, handed over as the page's script cannot import them.
 * @example installShortcutHelp(entries, '#study-content', { installShortcutKey, installShortcutTooltip, keepIdFree })
 */
export function installShortcutHelp(
  entries: ShortcutHelpEntry[],
  rootSelector: string,
  parts: {
    installShortcutKey: typeof installShortcutKey
    installShortcutTooltip: typeof installShortcutTooltip
    keepIdFree: typeof keepIdFree
  },
): void {
  const dialog = document.createElement('dialog')
  dialog.className = 'shortcut-dialog'
  const heading = document.createElement('h2')
  heading.id = 'shortcut-title'
  parts.keepIdFree(heading)
  dialog.setAttribute('aria-labelledby', heading.id)
  heading.textContent = 'Keyboard shortcuts'
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = 'Close'
  close.setAttribute('aria-label', 'Close keyboard shortcuts')
  close.setAttribute('data-shortcut-close', '')
  const search = document.createElement('input')
  search.type = 'search'
  search.placeholder = 'Search shortcuts'
  search.setAttribute('aria-label', 'Search shortcuts')
  const list = document.createElement('div')
  list.className = 'shortcut-list'
  // Created empty and never hidden: the sentence arrives with the first search that matches nothing.
  const empty = document.createElement('p')
  empty.setAttribute('role', 'status')
  const clear = document.createElement('button')
  clear.type = 'button'
  clear.textContent = 'Clear search'
  clear.hidden = true
  dialog.append(heading, close, search, list, empty, clear)
  document.body.append(dialog)
  let previousFocus: HTMLElement | undefined
  let renderedSignature = ''
  const available = () =>
    entries.filter(
      (entry) =>
        !entry.selector ||
        Array.from(document.querySelectorAll<HTMLElement>(entry.selector)).some(
          (control) =>
            // A control in a closed disclosure has a box, but nobody sees or reaches it.
            control.checkVisibility() &&
            !control.closest('[hidden],[inert]') &&
            !control.matches(':disabled'),
        ),
    )
  /**
   * Writes the no-match line for the list as it was just rendered; called by `render` after every search and every change of the shown shortcuts.
   * The line stays rendered either way: its sentence is the change a screen reader announces.
   * @param isListEmpty - Whether the search matched no shortcut.
   * @example showNoMatch(true) // the line reads "No shortcuts match."
   */
  const showNoMatch = (isListEmpty: boolean): void => {
    const sentence = isListEmpty ? 'No shortcuts match.' : ''
    // Written only when it changes, so the sentence is announced once for a run of searches without a match.
    if (empty.textContent !== sentence) empty.textContent = sentence
    // An empty paragraph keeps its margins and would open a gap under the list: the line has none while it is empty, whatever the page's stylesheet gives a paragraph.
    empty.style.margin = sentence ? '' : '0'
  }
  const render = (): void => {
    const query = search.value.trim().toLocaleLowerCase(),
      bindings = available()
    const signature = JSON.stringify([query, bindings])
    // Live playhead updates must not reset scrolling in an unchanged shortcut list.
    if (signature === renderedSignature) return
    renderedSignature = signature
    list.replaceChildren()
    let group: HTMLElement | undefined,
      contextName = ''
    for (const entry of bindings) {
      // Search includes scope so timeline-only bindings cannot be mistaken for global commands.
      if (
        ![entry.action, entry.keys, entry.context]
          .join(' ')
          .toLocaleLowerCase()
          .includes(query)
      )
        continue
      if (contextName !== entry.context) {
        contextName = entry.context
        group = document.createElement('section')
        const title = document.createElement('h3')
        title.textContent = contextName
        group.append(title)
        list.append(group)
      }
      const row = document.createElement('div')
      row.className = 'shortcut-row'
      const label = document.createElement('span')
      label.textContent = entry.action
      const keys = document.createElement('kbd')
      keys.textContent = entry.keys
      row.append(label, keys)
      group?.append(row)
    }
    showNoMatch(list.childElementCount === 0)
    clear.hidden = !query
  }
  /** Says whether the part of the page the list belongs to is shown; asked by `open` before it acts. @example isRootShown() // => false while another part of the page replaces it */
  const isRootShown = (): boolean =>
    Boolean(document.querySelector(rootSelector)?.getClientRects().length)
  const open = (): void => {
    // Repeated ? never replaces the dialog or its original return target.
    if (dialog.open || !isRootShown()) return
    previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined
    search.value = ''
    render()
    dialog.showModal()
    search.focus({ preventScroll: true })
  }
  parts.installShortcutKey(open)
  close.addEventListener('click', () => dialog.close())
  dialog.addEventListener(
    'keydown',
    (event) => {
      // Search fields consume Escape to clear text; the help contract closes on one press.
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      dialog.close()
    },
    { capture: true },
  )
  dialog.addEventListener('close', () => {
    const target =
      previousFocus?.isConnected &&
      previousFocus.getClientRects().length &&
      !previousFocus.closest('[hidden],[inert]')
        ? previousFocus
        : Array.from(
            document.querySelectorAll<HTMLElement>('[data-shortcut-help]'),
          ).find((control) => control.getClientRects().length > 0)
    target?.focus({ preventScroll: true })
  })
  const root = document.querySelector(rootSelector)
  if (root)
    new MutationObserver(() => {
      if (dialog.open) render()
    }).observe(root, { attributes: true, childList: true, subtree: true })
  search.addEventListener('input', render)
  clear.addEventListener('click', () => {
    search.value = ''
    render()
    search.focus({ preventScroll: true })
  })
  parts.installShortcutTooltip(
    [
      ...entries,
      {
        action: 'Close keyboard shortcuts',
        keys: 'Esc',
        context: 'Keyboard shortcuts dialog',
        selector: '[data-shortcut-close]',
      },
    ],
    parts.keepIdFree,
  )
}
