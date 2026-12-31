import { randomUUID } from 'node:crypto'

import {
  OLDER_BOOKS_ROUTE,
  PANE_RETURN_PRESS_WINDOW_MS,
  REPOSITORY_NARROW_WIDTH_PX,
  REPOSITORY_READER_DEBOUNCE_MS,
  REPOSITORY_VISITED_CITATIONS_LIMIT,
} from '../constants'
import type { RepositorySelection } from '../learnerSchemas'
import type {
  RepositoryReadyRequest,
  RepositoryViewMessage,
} from '../repositoryView'
import { installPaneFocusMemory } from '../utils/installPaneFocusMemory'
import { installShortcutKey } from '../utils/installShortcutKey'

import { KEYBOARD_SHORTCUTS_SHORTCUT, STUDY_STYLES } from './constants'
import { shortcutTooltipScript } from './shortcutHelpScript'

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void
  getState():
    | {
        key?: string
        location?: RepositorySelection['location']
        visited?: string[]
      }
    | undefined
  setState(state: unknown): void
}

/** Renders the approved compact article shell; {@link RepositoryReader} supplies escaped-by-DOM typed content separately. @example repositoryHtml() */
export function repositoryHtml(): string {
  const nonce = randomUUID()
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Repository Wiki · codebook</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">${STUDY_STYLES}
body{padding:20px 24px;font-size:16px;line-height:1.5}button,select{font:inherit}button{min-height:44px}h1{font-size:20px;line-height:1.3;margin:12px 0}h2{font-size:16px}.toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;border-bottom:1px solid var(--vscode-panel-border);padding-bottom:12px}.toolbar select{max-width:100%;min-height:44px}.layout{display:grid;grid-template-columns:minmax(0,72ch) minmax(210px,30ch);gap:24px}.article{min-width:0}.article section{border-top:1px solid var(--vscode-panel-border);padding:16px 0;margin:0}.article p{white-space:pre-wrap;overflow-wrap:anywhere}.badges{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.badge{font-size:13px;padding:2px 6px;border:1px solid var(--vscode-panel-border);border-radius:3px}.interpretation{border-left:3px solid var(--vscode-textLink-foreground);padding-left:12px}.context{min-width:0;border-left:1px solid var(--vscode-panel-border);padding-left:16px}.context button{display:block;text-align:left;width:100%;margin-bottom:4px;overflow-wrap:anywhere}.context h2{margin-top:20px}.context p,.context li{font-size:14px;overflow-wrap:anywhere}.context ol{padding-left:20px}.understanding{display:flex;align-items:center;min-height:44px;gap:10px}.understanding input{width:16px;height:16px;margin:0}.history{font-size:13px;overflow-wrap:anywhere}.source-link{max-width:100%;text-align:left;overflow-wrap:anywhere}.contents-compact{display:none}#state{min-height:24px}#latest{margin:12px 0}#article-title:focus{outline:1px solid var(--vscode-focusBorder)}
#observations button[aria-disabled="true"]{opacity:.6;cursor:default}#observations button[aria-disabled="true"]:hover{filter:none}
.visually-hidden{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media(max-width:${REPOSITORY_NARROW_WIDTH_PX - 1}px){body{padding:16px}.layout{display:block}.context{border-left:0;border-top:1px solid var(--vscode-panel-border);padding:0}.contents-wide{display:none}.contents-compact{display:block}.toolbar{align-items:stretch}.toolbar select{width:100%}}
</style></head><body><header class="toolbar"><strong>Repository Wiki</strong><label for="books">Book</label><select id="books"></select><label for="versions">Revision</label><select id="versions"></select><button id="refresh" data-action="refresh">Refresh</button><button id="connect" data-action="connect">Connect agent</button><button id="shortcuts" type="button" data-shortcut-help aria-label="Keyboard shortcuts" aria-keyshortcuts="?"><kbd>?</kbd></button></header>
<p id="older" class="muted" hidden><span id="older-count"></span> ${OLDER_BOOKS_ROUTE}</p><p id="state" role="status" aria-live="polite">Loading repository library…</p><p id="errors" class="error" role="status" aria-live="polite"></p><button id="retry" data-action="retry" hidden>Retry storage / refresh</button><div id="latest" hidden><span id="latest-text"></span> <button id="load-latest" data-action="latest">Load latest</button></div>
<div id="empty" hidden><h1>Your repository learning book</h1><p>Connect your agent, ask it to read repository sources and publish a learning book. Source reading and articles work without starting an application.</p></div>
<div id="reader" class="layout" hidden><article class="article"><header data-reading-region><nav aria-label="Wiki articles"><label for="nodes">Article</label><select id="nodes"></select></nav><h1 id="article-title" tabindex="-1"></h1><div class="badges"><span class="badge">Source-derived</span><span class="badge">Agent interpretation</span></div><p id="summary" class="muted"></p><details class="contents-compact"><summary>Contents</summary><nav id="contents-compact" aria-label="Article contents"></nav></details></header><div id="sections"></div><section data-reading-region><h2>Cited source</h2><div id="anchors"></div><button id="current-file" data-action="current-file">Open verified current file</button><p id="source-status" class="muted"></p></section><section data-reading-region><h2>Related observations</h2><div id="observations"></div></section><section data-reading-region><label class="understanding" for="understand"><input id="understand" type="checkbox" aria-describedby="progress-description"><span>understand</span><span id="save-state" class="muted"></span></label><span id="progress-description" class="visually-hidden">Your understanding applies to every citation in this article.</span><p id="progress-status" class="muted"></p><details><summary>Understanding history</summary><div id="history" class="history"></div></details></section></article><aside class="context" aria-label="Article context"><div class="contents-wide"><h2>Article navigation</h2><nav id="contents-wide"></nav></div><h2>Source-derived relationships</h2><p class="muted">Agent interpretation of cited code; runtime order requires linked observations.</p><div id="relations"></div><button id="back-top">Back to top ↑</button></aside></div>
<script nonce="${nonce}">${shortcutTooltipScript([KEYBOARD_SHORTCUTS_SHORTCUT])}(${repositoryClient.toString()})(${REPOSITORY_READER_DEBOUNCE_MS},${REPOSITORY_VISITED_CITATIONS_LIMIT},${PANE_RETURN_PRESS_WINDOW_MS},${installPaneFocusMemory.toString()},${installShortcutKey.toString()})</script></body></html>`
}

/**
 * Keeps article DOM stable during status updates and restores section-relative reading context after width changes; runs once in the Repository Wiki pane, which receives it as text from {@link repositoryHtml}.
 * It focuses by script only while its document has the focus, because a `focus()` in a webview takes the window's keyboard from the part of the editor the learner works in: a focus it could not place is owed to the document's next focus event, and so is the focus of the control the learner left the pane at ({@link installPaneFocusMemory}).
 * @param debounceMs - How long the pane waits after a scroll or a focus before it saves its reading place.
 * @param visitedLimit - How many visited citations the pane keeps.
 * @param returnPressWindowMs - How long after the window's focus event a pointer press still counts as the press the learner returned to the pane with.
 * @param installFocusMemory - {@link installPaneFocusMemory}, handed over as the pane's script cannot import it.
 * @param installHelpKey - {@link installShortcutKey}, handed over the same way; the pane asks for the editor's list.
 * @example repositoryClient(150, 512, 300, installPaneFocusMemory, installShortcutKey)
 */
function repositoryClient(
  debounceMs: number,
  visitedLimit: number,
  returnPressWindowMs: number,
  installFocusMemory: typeof installPaneFocusMemory,
  installHelpKey: typeof installShortcutKey,
): void {
  const api = acquireVsCodeApi()
  installHelpKey(() => api.postMessage({ type: 'keyboard-shortcuts' }))
  let saved = api.getState()
  const visited = new Set(saved?.visited ?? [])
  let current: RepositoryViewMessage | undefined,
    shownContent = '',
    focusedContent = '',
    presentedRevision = -1,
    location: RepositorySelection['location'],
    restoring = false,
    navigationFrame: number | undefined,
    timer: ReturnType<typeof setTimeout> | undefined
  const element = (id: string) => document.getElementById(id)!
  // The focus the pane owes: the element it would have focused in a document that has the focus. The newest wish replaces an older one, as the newest `focus()` would have. It is the control the learner left the pane at until a part of the pane names another place (an article's title, the place a revision returns to, the same control of a list that was rendered again).
  let focusOwed: (() => HTMLElement | null) | undefined
  /**
   * Places the focus the pane owes, once; called by {@link placeFocus} while this document has the focus, and at the document's next focus event otherwise.
   * @example payFocus()
   */
  const payFocus = (): void => {
    const find = focusOwed
    focusOwed = undefined
    find?.()?.focus({ preventScroll: true })
  }
  /**
   * Focuses an element for the pane itself (not for a press of the learner): at once in a document that has the focus, and at the document's next focus event in one that has not, so a pane the learner left takes no focus.
   * @param find - Finds the element when the focus is placed; a part that is rendered again meanwhile is then looked up anew.
   * @example placeFocus(() => element('article-title'))
   */
  const placeFocus = (find: () => HTMLElement | null): void => {
    focusOwed = find
    if (document.hasFocus()) payFocus()
  }
  // The editor takes the focus from the control the learner leaves the pane at and does not give it back: the pane owes it to that control, and reads the keyboard's place from the memory while the learner is away.
  const { keyboardControl } = installFocusMemory(
    returnPressWindowMs,
    (control) => {
      if (control) focusOwed = () => control
    },
    payFocus,
  )
  const text = (id: string, value: string): void => {
    element(id).textContent = value
  }
  const send = (value: object): void =>
    api.postMessage({ ...value, revision: current?.revision })
  const button = (label: string, id: string, action: () => void) => {
    const value = document.createElement('button')
    value.textContent = label
    value.id = id
    value.onclick = action
    return value
  }
  const choose = (
    target: HTMLElement,
    entries: { value: string; label: string }[],
    selected: string,
  ): void => {
    if (!(target instanceof HTMLSelectElement)) return
    const signature = JSON.stringify(entries)
    if (target.dataset.options !== signature) {
      target.replaceChildren(
        ...entries.map((entry) => {
          const option = document.createElement('option')
          option.value = entry.value
          option.textContent = entry.label
          return option
        }),
      )
      target.dataset.options = signature
    }
    target.value = selected
  }
  /** Selects the current article's reading anchor for {@link capture} while Return focus is pending, including after navigation from another article. @returns The current article's actual keyboard control, otherwise its pending Return element, or null when neither exists. @example readingAnchorControl()?.id // => 'evidence-1-recording' before its first focus */
  const readingAnchorControl = (): HTMLElement | null =>
    (focusedContent === shownContent ? keyboardControl() : undefined) ??
    document.getElementById(location ? location.focusId : '')
  /** Reads the box of an article control that is drawn; {@link capture} and {@link restore} anchor a reading place to nothing else. @returns `undefined` for a missing or hidden control, and for one outside the article's sections. @example drawnArticleBounds(readingAnchorControl())?.top // => 120 */
  const drawnArticleBounds = (
    control: HTMLElement | null,
  ): DOMRect | undefined => {
    if (!control?.closest('[data-section]')) return undefined
    const bounds = control.getBoundingClientRect()
    return bounds.height > 0 && bounds.width > 0 ? bounds : undefined
  }
  /** Tells whether a box lies wholly inside the viewport; {@link capture} keeps only such a control as a return anchor. @example isWhollyInView(control.getBoundingClientRect()) // => false once the control scrolled above the top edge */
  const isWhollyInView = (bounds: DOMRect): boolean =>
    bounds.top >= 0 &&
    bounds.bottom <= innerHeight &&
    bounds.left >= 0 &&
    bounds.right <= innerWidth
  /** Names the section at the top of the viewport and how far the learner has read into it; called by {@link capture}. @example readingSection() // => { sectionIndex: 2, fraction: 0.25 } */
  const readingSection = (): { sectionIndex: number; fraction: number } => {
    const sections = Array.from(
      document.querySelectorAll<HTMLElement>('[data-section]'),
    )
    let sectionIndex = 0
    sections.forEach((section, index) => {
      if (section.getBoundingClientRect().top <= 1) sectionIndex = index
    })
    const section = sections[sectionIndex]
    if (!section) return { sectionIndex, fraction: 0 }
    const { top } = section.getBoundingClientRect()
    return {
      sectionIndex,
      fraction: Math.min(
        1,
        Math.max(0, -top / Math.max(1, section.offsetHeight)),
      ),
    }
  }
  /** Gives a wholly visible article control's place in the viewport, a stable return anchor even when adjacent recovery text changes the section height; nothing for any other control. Called by {@link capture}. @example viewportAnchor(readingAnchorControl()) // => { focusViewportFraction: 0.4 } */
  const viewportAnchor = (
    control: HTMLElement | null,
  ): { focusViewportFraction?: number } => {
    const bounds = drawnArticleBounds(control)
    return control?.id && bounds && isWhollyInView(bounds)
      ? { focusViewportFraction: bounds.top / innerHeight }
      : {}
  }
  /** Captures current reading geometry for {@link persist} and status reflow, including a Return target before its document first gains focus. @returns A section-relative pose and any visible control's current viewport anchor. @example const pose = capture() // => current reading position without taking focus */
  const capture = (): RepositorySelection['location'] => {
    if (!current?.selection) return undefined
    // A pending Return may have no current keyboard memory, or retain the reused title's earlier article memory.
    const readingControl = readingAnchorControl()
    return {
      ...readingSection(),
      focusId: readingControl?.id || location?.focusId || 'article-title',
      ...viewportAnchor(readingControl),
    }
  }
  const persist = (): void => {
    // A save due while an explicit Return is pending would publish intermediate layout as the learner's new place.
    if (
      navigationFrame !== undefined ||
      restoring ||
      !current?.selection ||
      current.loading
    )
      return
    location = capture()
    api.setState({ key: shownContent, location, visited: [...visited] })
    send({ type: 'location', selection: { ...current.selection, location } })
  }
  /** Retires an older Return when a new host revision or an in-article navigation chooses another reading place. @example cancelPendingNavigation() */
  const cancelPendingNavigation = (): void => {
    if (navigationFrame !== undefined) cancelAnimationFrame(navigationFrame)
    navigationFrame = undefined
  }
  /** Saves the destination that Contents or Back to top just scrolled to and focused, even during an earlier restoration. @example persistReadingMove() */
  const persistReadingMove = (): void => {
    cancelPendingNavigation()
    restoring = false
    persist()
  }
  /** Restores reading geometry after navigation, resize or status reflow; status updates pass their current pose without replacing saved navigation intent. @param focus - Whether the caller also owes the target keyboard focus. @param target - A temporary current pose, or the saved navigation location by default. @example restore(false, capture()) */
  const restore = (focus: boolean, target = location): void => {
    if (!target) return
    restoring = true
    const section = document.querySelector<HTMLElement>(
      `[data-section="${target.sectionIndex}"]`,
    )
    if (section)
      window.scrollTo(
        0,
        window.scrollY +
          section.getBoundingClientRect().top +
          section.offsetHeight * target.fraction,
      )
    const focusId = target.focusId,
      bounds = drawnArticleBounds(element(focusId))
    // Restore only an existing article anchor; old positions and hidden/missing targets keep the section-relative fallback.
    if (target.focusViewportFraction !== undefined && bounds) {
      const offset = Math.min(
        innerHeight * target.focusViewportFraction,
        Math.max(0, innerHeight - bounds.height),
      )
      window.scrollTo(0, window.scrollY + bounds.top - offset)
    }
    if (focus) placeFocus(() => document.getElementById(focusId))
    requestAnimationFrame(() => {
      restoring = false
    })
  }
  const select = (selection: RepositorySelection): void => {
    persist()
    send({ type: 'select', selection })
  }
  document.addEventListener('click', (event) => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-action]')
        : null
    if (target?.dataset.action) {
      persist()
      send({ type: 'action', action: target.dataset.action })
    }
  })
  element('books').onchange = (event): void => {
    const id =
        event.target instanceof HTMLSelectElement ? event.target.value : '',
      book = current?.catalog.find((value) => value.bookId === id)
    if (book?.revision && book.firstNodeId)
      select({
        bookId: book.bookId,
        revision: book.revision,
        nodeId: book.firstNodeId,
        anchorIndex: 0,
      })
  }
  element('versions').onchange = (event): void => {
    if (current?.selection && event.target instanceof HTMLSelectElement)
      select({
        ...current.selection,
        revision: Number(event.target.value),
        anchorIndex: 0,
        location: undefined,
      })
  }
  element('nodes').onchange = (event): void => {
    if (current?.selection && event.target instanceof HTMLSelectElement)
      select({
        ...current.selection,
        nodeId: event.target.value,
        anchorIndex: 0,
        location: undefined,
      })
  }
  /** Says whether the host cannot keep the learner's decision now, so a press of the understanding check sends nothing: the article loads, a decision is being saved, or the decisions are unknown. @example if (isUnderstandingPressBlocked(input)) return */
  const isUnderstandingPressBlocked = (input: HTMLInputElement): boolean =>
    !current ||
    current.saving ||
    current.loading ||
    !current.understanding?.known ||
    input.getAttribute('aria-disabled') === 'true'
  element('understand').onchange = (event): void => {
    if (!(event.target instanceof HTMLInputElement)) return
    const understood = event.target.checked
    event.target.checked = current?.understanding?.understood ?? false
    // Keep pending writes focusable while rejecting repeated keyboard/pointer input until the host settles.
    if (isUnderstandingPressBlocked(event.target)) return
    event.target.setAttribute('aria-disabled', 'true')
    send({ type: 'understanding', understood })
  }
  element('back-top').onclick = (): void => {
    window.scrollTo(0, 0)
    element('article-title').focus({ preventScroll: true })
    persistReadingMove()
  }
  window.addEventListener('scroll', () => {
    if (!restoring) {
      clearTimeout(timer)
      timer = setTimeout(persist, debounceMs)
    }
  })
  document.addEventListener('focusin', () => {
    // Only actual focus on this article authorizes its keyboard memory over a pending Return anchor.
    focusedContent = shownContent
    if (!restoring) {
      clearTimeout(timer)
      timer = setTimeout(persist, debounceMs)
    }
  })
  window.addEventListener('resize', () => restore(false))
  window.addEventListener('pagehide', persist)
  /** The book a message shows an article of. */
  type ShownBook = NonNullable<RepositoryViewMessage['book']>
  /** A runtime observation the book links to an article. */
  type EvidenceLink = ShownBook['links'][number]
  /** The article a message shows, with what the pane draws of its book for it. */
  type ShownArticle = {
    book: ShownBook
    node: ShownBook['revision']['document']['nodes'][number]
    selection: RepositorySelection
    links: EvidenceLink[]
    /** Names the article's revision; a new one replaces the pane's content and a learner's place in it. */
    place: string
  }
  /** Finds the article a message shows; `undefined` while no book is open or the book has not the selected article. @example shownArticle(message)?.place // => 'store/3/seed' */
  const shownArticle = ({
    book,
    selection,
  }: RepositoryViewMessage): ShownArticle | undefined => {
    const node = book?.revision.document.nodes.find(
      (value) => value.id === selection?.nodeId,
    )
    if (!book || !node || !selection) return undefined
    return {
      book,
      node,
      selection,
      links: book.links.filter((link) => link.nodeId === node.id),
      place: `${selection.bookId}/${selection.revision}/${node.id}`,
    }
  }
  /** Names the shown revision and when it was published, for the pane's status line. @example revisionLine(selection, book) // => 'Revision 3 · 12/26/2026, 4:00:00 PM' */
  const revisionLine = (
    selection: RepositorySelection,
    book: ShownBook,
  ): string =>
    `Revision ${selection.revision} · ${new Date(book.revision.publishedAt).toLocaleString()}`
  /** Says what the pane shows (an article, a library or nothing yet) and what went wrong; called by {@link renderRepository}. @example renderLibraryState(message) */
  const renderLibraryState = (message: RepositoryViewMessage): void => {
    const { book, catalog, error, loading, selection } = message
    text('errors', error ?? '')
    element('retry').hidden = !error
    const shown =
      selection && book ? revisionLine(selection, book) : 'Repository library'
    text('state', loading ? 'Loading selected article…' : shown)
    element('empty').hidden = Boolean(book) || loading || catalog.length > 0
    element('reader').hidden = !shownArticle(message)
  }
  /** Lists the books that can be opened, and says how many older ones the list leaves out; called by {@link renderRepository}. @example renderBookChoice(message) */
  const renderBookChoice = ({
    catalog,
    selection,
    unlistedBooks,
  }: RepositoryViewMessage): void => {
    element('older').hidden = !unlistedBooks
    // A browser reads a hidden description aloud too, so the list names the note only while it is shown.
    if (unlistedBooks)
      element('books').setAttribute('aria-describedby', 'older')
    else element('books').removeAttribute('aria-describedby')
    text(
      'older-count',
      `The Book list leaves out ${unlistedBooks} older ${unlistedBooks === 1 ? 'book' : 'books'}.`,
    )
    choose(
      element('books'),
      catalog
        .filter((entry) => entry.status === 'available')
        .map((entry) => ({
          value: entry.bookId,
          label: entry.title ?? entry.bookId,
        })),
      selection?.bookId ?? '',
    )
  }
  /** Lists the selected book's revisions and offers the latest one while the learner reads another; called by {@link renderRepository}. @example renderRevisionChoice(message) */
  const renderRevisionChoice = ({
    book,
    catalog,
    selection,
  }: RepositoryViewMessage): void => {
    const entry = catalog.find((value) => value.bookId === selection?.bookId)
    choose(
      element('versions'),
      (entry?.revisions ?? []).map((revision) => ({
        value: String(revision),
        label: `Revision ${revision}`,
      })),
      String(selection?.revision ?? ''),
    )
    element('latest').hidden =
      !book || book.latestRevision === selection?.revision
    text(
      'latest-text',
      book
        ? `You are reading a historical revision. Revision ${book.latestRevision} is available.`
        : '',
    )
  }
  /** Builds one section of an article; called by {@link drawSections}. @example articleSection({ title: 'Seeding', text: '…' }, 0).id // => 'section-0' */
  const articleSection = (
    part: ShownArticle['node']['sections'][number],
    index: number,
  ): HTMLElement => {
    const section = document.createElement('section')
    section.dataset.readingRegion = ''
    section.id = `section-${index}`
    section.tabIndex = -1
    const heading = document.createElement('h2')
    heading.textContent = `${index + 1}. ${part.title}`
    const paragraph = document.createElement('p')
    paragraph.className = 'interpretation'
    paragraph.textContent = part.text
    section.append(heading, paragraph)
    return section
  }
  /** Draws an article's sections, numbers the page's reading regions with them, and lists the sections in both Contents; called by {@link openArticle}. @example drawSections(article.node) */
  const drawSections = (node: ShownArticle['node']): void => {
    element('sections').replaceChildren(...node.sections.map(articleSection))
    document
      .querySelectorAll<HTMLElement>('[data-reading-region]')
      .forEach((region, index) => {
        region.dataset.section = String(index)
      })
    for (const id of ['contents-wide', 'contents-compact'])
      element(id).replaceChildren(
        ...node.sections.map((part, index) =>
          button(`${index + 1}. ${part.title}`, `${id}-${index}`, () => {
            element(`section-${index}`).scrollIntoView()
            element(`section-${index}`).focus({ preventScroll: true })
            persistReadingMove()
          }),
        ),
      )
  }
  /** Lists the source-derived relationships of an article, each with a button that opens the other article; called by {@link openArticle}. @example drawRelations(article) */
  const drawRelations = ({ book, node, selection }: ShownArticle): void => {
    const { edges, nodes } = book.revision.document
    const relations = edges
      .filter((edge) => edge.from === node.id || edge.to === node.id)
      .map((edge, index) => {
        const otherId = edge.from === node.id ? edge.to : edge.from,
          other = nodes.find((value) => value.id === otherId)!
        const container = document.createElement('div')
        const paragraph = document.createElement('p')
        paragraph.textContent = `${edge.relationship}: ${edge.explanation}`
        container.append(
          button(other.title, `relation-${index}`, () =>
            select({
              ...selection,
              nodeId: otherId,
              anchorIndex: 0,
              location: undefined,
            }),
          ),
          paragraph,
        )
        return container
      })
    element('relations').replaceChildren(...relations)
    if (!relations.length)
      text('relations', 'No relationships authored for this article.')
  }
  /** Starts an article the learner has no place in at its top, with the keyboard on its title; called by {@link openArticle}. @example startAtTitle() */
  const startAtTitle = (): void => {
    window.scrollTo(0, 0)
    // A wrapped toolbar can hide the title; reveal it only when this deferred default focus is paid.
    placeFocus(() => {
      const title = element('article-title'),
        bounds = title.getBoundingClientRect()
      // Preserve the default top position when the title is already fully visible.
      if (bounds.top < 0 || bounds.bottom > window.innerHeight)
        title.scrollIntoView({ block: 'nearest' })
      return title
    })
  }
  /** Replaces the pane's content with another article or revision and takes over the learner's place in it; called by {@link renderArticle}. @example openArticle(article) */
  const openArticle = (article: ShownArticle): void => {
    const { book, node, place, selection } = article
    // Explicit Study Return wins over viewport state saved while native panes moved.
    shownContent = place
    location =
      selection.location ?? (saved?.key === place ? saved.location : undefined)
    saved = undefined
    text('article-title', node.title)
    text('summary', book.revision.document.summary)
    drawSections(node)
    drawRelations(article)
    if (!location) startAtTitle()
  }
  /** Draws a button for each citation of an article, once per article: status changes then update the labels in place ({@link labelCitations}), without replacing the learner's focused control. Called by {@link renderArticle}. @example drawCitations(article) */
  const drawCitations = ({ node, place }: ShownArticle): void => {
    if (element('anchors').dataset.key === place) return
    element('anchors').dataset.key = place
    element('anchors').replaceChildren(
      ...node.anchors.map((_anchor, index) => {
        const source = button('', `anchor-${index}`, () => {
          if (current?.selection)
            select({
              ...current.selection,
              anchorIndex: index,
              location: capture(),
            })
        })
        source.className = 'source-link'
        return source
      }),
    )
  }
  /** Counts a citation as visited once the editor has shown it, whichever citation is selected later; called by {@link renderArticle}. @example visitCitation(message, article) */
  const visitCitation = (
    message: RepositoryViewMessage,
    { node, selection }: ShownArticle,
  ): void => {
    const anchor = node.anchors[selection.anchorIndex],
      citationKey = JSON.stringify(anchor)
    if (message.loading || !anchor || visited.has(citationKey)) return
    visited.add(citationKey)
    // Bound presentation-only link history; learner understanding is stored independently in the host ledger.
    while (visited.size > visitedLimit)
      visited.delete(visited.values().next().value!)
    api.setState({ key: shownContent, location, visited: [...visited] })
  }
  /** Writes each citation's place, its source's status and whether it was visited or is selected; called by {@link renderArticle}. @example labelCitations(message, article) // 'src/store.ts:4–12 · current · visited' */
  const labelCitations = (
    message: RepositoryViewMessage,
    { node, selection }: ShownArticle,
  ): void =>
    node.anchors.forEach((anchor, index) => {
      const state = message.sources.find(
          (value) => value.path === anchor.path && value.hash === anchor.hash,
        ),
        isSelected = selection.anchorIndex === index,
        wasVisited = visited.has(JSON.stringify(anchor)),
        control = element(`anchor-${index}`)
      control.className = `source-link link${wasVisited ? ' visited' : ''}`
      control.setAttribute('aria-current', String(isSelected))
      text(
        `anchor-${index}`,
        `${anchor.path}:${anchor.startLine}–${anchor.endLine} · ${state?.status ?? 'unverified'}${wasVisited ? ' · visited' : ''}${isSelected ? ' · selected' : ''}`,
      )
    })
  /** The two controls of a linked observation: `false` opens its saved stop, `true` its recording. */
  const evidenceKinds = [false, true]
  /** Names the control that opens a linked observation or its recording, which a Return focuses again. @example evidenceId(link, true) // => 'evidence-1-recording' */
  const evidenceId = (link: EvidenceLink, recording: boolean): string =>
    `evidence-${link.linkIndex}-${recording ? 'recording' : 'observation'}`
  /** Says whether a linked observation, or its recording, can be opened. @example isEvidenceAvailable(link, true) // => false for a recording that was deleted */
  const isEvidenceAvailable = (
    link: EvidenceLink,
    recording: boolean,
  ): boolean =>
    link.status === 'available' &&
    (!recording || link.recording.status === 'available')
  /** Builds the control that opens a linked observation or its recording; called by {@link observationEntry}. @example evidenceControl(link, true).textContent // => 'View recording' */
  const evidenceControl = (
    link: EvidenceLink,
    recording: boolean,
  ): HTMLButtonElement =>
    button(
      recording ? 'View recording' : 'View observation',
      evidenceId(link, recording),
      () => {
        // ARIA-disabled controls retain Return focus; reject keyboard and pointer activation here.
        if (current?.loading || !isEvidenceAvailable(link, recording)) return
        persist()
        send({
          type: 'evidence',
          linkIndex: link.linkIndex,
          recording,
          selection: { ...current?.selection, location },
        })
      },
    )
  /** Says what to do about a recording that cannot be opened, keeping recovery readable while preserving its exact diagnostic on demand; called by {@link observationEntry}. @example recordingRecovery('Recording files are missing.') */
  const recordingRecovery = (reason: string | undefined): HTMLElement[] => {
    const recovery = document.createElement('p'),
      details = document.createElement('details'),
      summary = document.createElement('summary'),
      diagnostic = document.createElement('p')
    recovery.className = 'muted'
    recovery.textContent =
      'Recording unavailable. Refresh the article or ask your agent to check it.'
    summary.textContent = 'Recording details'
    diagnostic.textContent =
      reason ?? 'No verified recording for this observation.'
    details.append(summary, diagnostic)
    return [recovery, details]
  }
  /** Builds the entry of a linked observation: its study and time, and the controls that open it; called by {@link drawObservations}. @example observationEntry(link) */
  const observationEntry = (link: EvidenceLink): HTMLElement => {
    const container = document.createElement('div'),
      caption = document.createElement('p')
    caption.textContent = `${link.outcome} saved study · ${link.studyId} · ${(link.elapsedMs / 1000).toFixed(2)} s${link.status === 'unavailable' ? ` · ${link.reason}` : ''}`
    container.append(
      caption,
      ...evidenceKinds.map((recording) => evidenceControl(link, recording)),
    )
    if (link.recording.status !== 'available')
      container.append(...recordingRecovery(link.recording.reason))
    return container
  }
  /**
   * Lists the observations linked to an article, again only when they change; called by {@link renderArticle}.
   * Observation identity is independent of current citation status and selected citation index.
   * @param article - The shown article.
   * @param isNewArticle - Whether the article was just opened: it already owns its title or explicit Return focus, and only its own list update hands the keyboard to the same control.
   * @example drawObservations(article, false)
   */
  const drawObservations = (
    { links, place }: ShownArticle,
    isNewArticle: boolean,
  ): void => {
    const list = element('observations'),
      evidenceKey = JSON.stringify([place, links])
    if (list.dataset.key === evidenceKey) return
    list.dataset.key = evidenceKey
    const focused = keyboardControl()
    const focusedId =
      !isNewArticle && focused && list.contains(focused)
        ? focused.id
        : undefined
    list.replaceChildren(...links.map(observationEntry))
    if (!links.length)
      text(
        'observations',
        'No runtime observation linked. This article explains source-derived behavior.',
      )
    if (focusedId) placeFocus(() => document.getElementById(focusedId))
  }
  /** Names what keeps the cited sources from standing for the current files; a changed one comes first. Read by the source, status and progress lines. @example sourceWarning(message) // => 'Review needed' */
  const sourceWarning = ({
    sources,
  }: RepositoryViewMessage):
    'Review needed' | 'Current source unverified' | undefined => {
    if (sources.some((source) => source.status === 'changed'))
      return 'Review needed'
    return sources.some((source) => source.status === 'unavailable')
      ? 'Current source unverified'
      : undefined
  }
  /** Says how the article's cited sources stand to the current files; called by {@link renderArticle}. @example sourceStatusLine(message) // => 'All cited source hashes match the current files.' */
  const sourceStatusLine = (message: RepositoryViewMessage): string => {
    if (!message.sources.length) return 'Checking current citations…'
    switch (sourceWarning(message)) {
      case 'Review needed':
        return 'Review needed — cited source changed. Retained source and earlier understanding remain available.'
      case 'Current source unverified':
        return 'Current source unverified — retained source remains available.'
      default:
        return 'All cited source hashes match the current files.'
    }
  }
  /** Keeps old article actions inert until the selected article and source have finished loading; called by {@link renderArticle} once every control is drawn. @example offerArticleControls(message, article) */
  const offerArticleControls = (
    message: RepositoryViewMessage,
    { links, node, selection }: ShownArticle,
  ): void => {
    document
      .querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
        '#reader button, #reader select, #books, #versions, #load-latest',
      )
      .forEach((control) => {
        control.disabled = message.loading
      })
    // Unavailable evidence remains focusable for exact Return; its handler blocks activation independently.
    for (const link of links)
      for (const recording of evidenceKinds)
        element(evidenceId(link, recording)).setAttribute(
          'aria-disabled',
          String(message.loading || !isEvidenceAvailable(link, recording)),
        )
    const anchor = node.anchors[selection.anchorIndex],
      currentFile = element('current-file')
    if (currentFile instanceof HTMLButtonElement)
      currentFile.disabled =
        message.loading ||
        !message.sources.some(
          (source) =>
            source.path === anchor?.path &&
            source.hash === anchor.hash &&
            source.status === 'current',
        )
  }
  /** Sets the learner's understanding check; called by {@link renderArticle}. @example renderUnderstandingCheck(message) */
  const renderUnderstandingCheck = ({
    loading,
    saving,
    understanding,
  }: RepositoryViewMessage): void => {
    const checkbox = element('understand')
    if (!(checkbox instanceof HTMLInputElement)) return
    // Native disabled blurs a focused checkbox; saving retains its focus and exposes the temporary ARIA state.
    checkbox.checked = understanding?.understood ?? false
    checkbox.disabled = loading || !understanding?.known
    checkbox.setAttribute('aria-disabled', String(saving || checkbox.disabled))
  }
  /** Words what the learner has to do again for the article, and that an earlier decision is kept; called by {@link renderProgress}. @example progressLine(message) // => 'Review needed · historical understanding retained' */
  const progressLine = (message: RepositoryViewMessage): string => {
    const warning = sourceWarning(message),
      { understanding } = message
    if (warning)
      return `${warning}${understanding?.understood ? ' · historical understanding retained' : ''}`
    return understanding?.reviewNeeded ? 'Review needed' : ''
  }
  /** Writes the article's progress and the learner's earlier decisions; called by {@link renderArticle}. @example renderProgress(message) */
  const renderProgress = (message: RepositoryViewMessage): void => {
    const progress = progressLine(message)
    text('progress-status', progress)
    element('progress-status').hidden = !progress
    text(
      'history',
      message.understanding?.history
        .map(
          (decision) =>
            `${decision.understood ? 'Understood' : 'Unchecked'} · ${new Date(decision.at).toLocaleString()} · ${decision.context.kind === 'citations' ? decision.context.hash.slice(0, 12) : decision.sourceHash.slice(0, 12)}`,
        )
        .join('\n') || 'No understanding decision yet.',
    )
  }
  /**
   * Brings the learner to the place a host revision asks for, once the article is loaded, even when the article's DOM already exists; status-only updates leave focus alone. Called by {@link renderArticle}.
   * @param message - The current message, whose revision is presented once.
   * @param requested - The place its selection names, if any.
   * @param isNewArticle - Whether {@link openArticle} took the place over already.
   * @example presentRevision(message, message.selection.location, false)
   */
  const presentRevision = (
    message: RepositoryViewMessage,
    requested: RepositorySelection['location'],
    isNewArticle: boolean,
  ): void => {
    if (message.loading || presentedRevision === message.revision) return
    presentedRevision = message.revision
    if (!isNewArticle) location = requested ?? location
    cancelPendingNavigation()
    const target = location
    if (!target) return
    navigationFrame = requestAnimationFrame(() => {
      navigationFrame = undefined
      // A loading model retires this frame's reading and keyboard restoration.
      if (current?.revision === message.revision && !current.loading)
        restore(true, target)
    })
  }
  /**
   * Draws the article a message shows, keeping its DOM while only a status changes, and tells the host; called by {@link renderRepository}.
   * @param message - The current message.
   * @param article - Its article.
   * @param settledPose - The reading place before a status update, which the update must not move; `undefined` for any other message.
   * @example renderArticle(message, article, undefined)
   */
  const renderArticle = (
    message: RepositoryViewMessage,
    article: ShownArticle,
    settledPose: RepositorySelection['location'],
  ): void => {
    const { book, node, selection } = article,
      isNewArticle = article.place !== shownContent
    choose(
      element('nodes'),
      book.revision.document.nodes.map((value) => ({
        value: value.id,
        label: value.title,
      })),
      node.id,
    )
    if (isNewArticle) openArticle(article)
    drawCitations(article)
    visitCitation(message, article)
    labelCitations(message, article)
    drawObservations(article, isNewArticle)
    text('source-status', sourceStatusLine(message))
    text('save-state', message.saving ? 'Saving…' : '')
    offerArticleControls(message, article)
    renderUnderstandingCheck(message)
    if (!message.loading)
      text(
        'state',
        [revisionLine(selection, book), sourceWarning(message)]
          .filter(Boolean)
          .join(' · '),
      )
    renderProgress(message)
    // Preserve the current viewport through status reflow without changing its saved navigation intent or taking keyboard focus.
    if (!isNewArticle && settledPose) restore(false, settledPose)
    presentRevision(message, selection.location, isNewArticle)
    api.postMessage({
      type: 'rendered',
      revision: message.revision,
      selection: { ...selection, location },
      width: window.innerWidth,
    })
  }
  /** Says whether a message only updates the status of the settled article the pane shows; read by {@link renderRepository} before that message becomes the current one. @example isStatusUpdate(message) // => true for a second message of one revision */
  const isStatusUpdate = (message: RepositoryViewMessage): boolean =>
    !message.loading &&
    current?.revision === message.revision &&
    !current.loading
  /** Draws a message of the reader, the whole state of the pane; called by the pane's message listener. @example renderRepository(message) */
  const renderRepository = (message: RepositoryViewMessage): void => {
    // Status labels can reflow a settled article; capture the actual pose before changing them, including recent unsaved scrolling.
    const settledPose = isStatusUpdate(message) ? capture() : undefined
    current = message
    renderLibraryState(message)
    renderBookChoice(message)
    renderRevisionChoice(message)
    const article = shownArticle(message)
    if (article) renderArticle(message, article, settledPose)
  }
  window.addEventListener('message', (event) => {
    const message: RepositoryReadyRequest | RepositoryViewMessage | undefined =
      event.data
    // The reader asks again for a ready that reached it while the pane still counted as hidden (CR5-6).
    if (message?.type === 'announce-ready') api.postMessage({ type: 'ready' })
    else if (message?.type === 'repository') renderRepository(message)
  })
  api.postMessage({ type: 'ready' })
}
