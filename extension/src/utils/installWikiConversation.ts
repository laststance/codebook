import type { WikiConversationAnswer } from '../wikiConversationRoutes'

import type { WikiBlock } from './wikiMarkdownBlocks'
import type { WikiSpan } from './wikiMarkdownSpans'
import type { WikiTurnView } from './wikiTurnView'

/** What the page script reads of its window; a test hands its own. */
type ConversationWindow = Pick<
  Window & typeof globalThis,
  | 'document'
  | 'fetch'
  | 'setTimeout'
  | 'clearTimeout'
  | 'performance'
  | 'sessionStorage'
  | 'location'
  | 'innerHeight'
  | 'addEventListener'
>

/** What the served page script hands to {@link installWikiConversation}. */
type ConversationPageSettings = {
  /** Path prefix of the reader that served the page, for example "/w/<token>/". */
  readerPrefix: string
  routes: { ask: string; conversation: string; stop: string; clear: string }
  /** The question form of the page, its field, its button and the status line that tells a screen reader what happens. */
  form: HTMLElement
  field: HTMLTextAreaElement | HTMLInputElement
  submit: HTMLButtonElement
  status: HTMLElement
  /** What the status line says while the first question of a conversation waits: the editor may ask for consent. */
  firstQuestionStatus: string
  styles: string
  retryMs: number
  retryLimit: number
  /** How often a page without a running question looks whether another tab, or a new publish of the Wiki, changed what it shows. */
  idleMs: number
  /** How many sections of the Wiki an answer names at most. */
  explainedInLimit: number
}

/** A section of the Wiki that explains lines an answer cites. */
type Explained = WikiTurnView['explainedIn'][number]

/** One turn on the page: the view it shows and the parts of its article. */
type ShownTurn = {
  view: WikiTurnView
  /** When the running question was asked, by the page's own clock. */
  startedAtMs: number
  article: HTMLElement
  state: HTMLElement
  answer: HTMLElement
  /** What the learner has to know before they rely on the answer. */
  notes: HTMLElement
  /** The links to the sections of the Wiki that explain the cited lines. */
  explained: HTMLElement
  /** The disclosure of the cited files and of what was not read, and its line. */
  basis: HTMLElement
  basisLine: HTMLElement
  sources: HTMLElement
  gaps: HTMLElement
}

/**
 * Shows the conversation of a Wiki above the question field of a served page, and sends questions, **Stop** and **Clear conversation** to the reader, which holds it.
 *
 * Why the page holds nothing: another chapter is another page. It asks for the turns when it loads and goes on where the last one was, also with an answer that is still being written.
 * Trigger: the reader embeds this function into `codebook-qa.js` with `toString()` and the script calls it once per page load, so it must stay free of imports and outer variables. Every text of the model and every path goes into the page as text, never as markup.
 *
 * @param page - The page's window.
 * @param settings - The page's question form and where its reader answers.
 * @example
 * installWikiConversation(window, { readerPrefix: '/w/token/', routes, form, field, submit, status, … })
 */
export function installWikiConversation(
  page: ConversationWindow,
  settings: ConversationPageSettings,
): void {
  const { document } = page
  const { form, field, submit, status } = settings
  const FOLDED_KEY = 'codebook-wiki-conversation-folded'
  const GONE_SENTENCE =
    'Codebook does not answer. Run Codebook: Open LLM Wiki in Browser in your editor to go on.'
  /** How far below the upper edge of the article a heading may stand and count as reached: a link leaves 16 px above it, and a line of text goes along. */
  const HEADING_REACH_PX = 40
  // A published page may bring text in the field, and a button over the whole window that sends it: a question is only what the learner writes, or gets back.
  if (field.value === field.defaultValue) field.value = ''
  field.defaultValue = ''
  const askLabel = submit.textContent
  // The longer label keeps the button's width while the shorter one shows, so its edge stays under the pointer.
  submit.setAttribute('data-codebook-widest-label', askLabel)

  /** Makes an element with a class and a text. @example make('p', 'wiki-note', 'Stopped.') */
  const make = (tag: string, className: string, text = ''): HTMLElement => {
    const element = document.createElement(tag)
    element.className = className
    element.textContent = text
    return element
  }
  /** Makes a button that submits nothing. @example makeButton('wiki-clear', 'Clear conversation', clear) */
  const makeButton = (
    className: string,
    text: string,
    press: () => void,
  ): HTMLElement => {
    const button = make('button', className, text)
    button.setAttribute('type', 'button')
    button.addEventListener('click', press)
    return button
  }

  const styles = document.createElement('style')
  styles.textContent = settings.styles
  document.head.append(styles)
  const composer = form.closest<HTMLElement>('.composer') ?? form
  const section = make('section', 'wiki-conversation')
  section.setAttribute('aria-label', 'Conversation')
  section.setAttribute('data-codebook-conversation', '')
  section.hidden = true
  const bar = make('div', 'wiki-conversation-bar')
  const turnList = make('div', 'wiki-turns')
  turnList.setAttribute('role', 'group')
  turnList.setAttribute('aria-label', 'Questions and answers')
  // The list scrolls, so the keyboard must reach it.
  turnList.setAttribute('tabindex', '0')

  const shown = new Map<number, ShownTurn>()
  let revision = -1
  let isLookWanted = false
  let looking: Promise<void> | undefined
  let sending: Promise<void> | undefined
  /** The question this page asked and has not seen as a turn yet; a short answer is complete before the page looks. */
  let asked: { turn: number | undefined; question: string } | undefined
  let failedReads = 0
  let secondsTimer = 0
  let idleTimer = 0

  /** Tells what happened. A quiet sentence is for a screen reader alone, because the conversation shows it already. */
  const announce = (sentence: string, isQuiet = false): void => {
    if (isQuiet) status.setAttribute('data-codebook-quiet', '')
    else status.removeAttribute('data-codebook-quiet')
    status.textContent = sentence
  }
  const runningTurn = (): ShownTurn | undefined =>
    [...shown.values()].find(({ view }) => view.state === 'running')

  /** Sends one request that changes the conversation. @returns What the reader answers. @throws What the reader answers for a refusal, or that it does not answer. */
  const send = async (
    route: string,
    body: object,
  ): Promise<{ turn?: number }> => {
    let response: Response
    try {
      response = await page.fetch(settings.readerPrefix + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    } catch {
      throw new Error(GONE_SENTENCE)
    }
    const answer = await response.json()
    if (!response.ok) throw new Error(answer.error || GONE_SENTENCE)
    return answer
  }

  /** Folds or opens the list; remembered for this tab. */
  const setFolded = (isFolded: boolean): void => {
    turnList.hidden = isFolded
    foldButton.setAttribute('aria-expanded', String(!isFolded))
    try {
      page.sessionStorage.setItem(FOLDED_KEY, String(isFolded))
    } catch {
      // A browser that stores nothing opens the list at every page.
    }
  }
  const wasFolded = (): boolean => {
    try {
      return page.sessionStorage.getItem(FOLDED_KEY) === 'true'
    } catch {
      return false
    }
  }

  const isAtEnd = (): boolean =>
    turnList.scrollHeight - turnList.scrollTop - turnList.clientHeight < 24
  /** Moves the list to its newest turn: to its end, but never past the top of the newest question, so an answer is read from its start. */
  const showNewest = (): void => {
    const newest = [...shown.values()].at(-1)
    if (!newest) return
    turnList.scrollTop = Math.min(
      turnList.scrollHeight - turnList.clientHeight,
      newest.article.offsetTop - turnList.offsetTop,
    )
  }

  /** Says where a turn stands: what runs and for how long, or why there is no answer. */
  const stateSentence = ({ view, startedAtMs }: ShownTurn): string => {
    if (view.state === 'running') {
      const seconds = Math.floor((page.performance.now() - startedAtMs) / 1_000)
      const step = view.phase === 'answering' ? 'Answering…' : 'Choosing files…'
      return `${step} ${Math.max(0, seconds)} s`
    }
    if (view.state === 'failed') return `Not answered: ${view.note}`
    return view.note ?? (view.state === 'stopped' ? 'Stopped.' : '')
  }
  /** Writes the seconds of the running question once a second, while one runs. */
  const showSeconds = (): void => {
    page.clearTimeout(secondsTimer)
    const turn = runningTurn()
    if (!turn) return
    turn.state.textContent = stateSentence(turn)
    secondsTimer = page.setTimeout(showSeconds, 1_000)
  }

  /** Makes the elements of a line's runs: text in its style, and the links to cited lines. */
  const spanNodes = (spans: readonly WikiSpan[]): (Node | string)[] =>
    spans.map((span) => {
      if ('citation' in span) {
        const link = make('a', 'wiki-chip', span.citation.label)
        link.setAttribute('href', span.citation.uri)
        link.setAttribute('title', span.citation.title)
        return link
      }
      let node: Node | string = span.text
      for (const [isStyled, tag] of [
        [span.isCode, 'code'],
        [span.isEmphasis, 'em'],
        [span.isStrong, 'strong'],
      ] as const) {
        if (!isStyled) continue
        const styled = make(tag, '')
        styled.append(node)
        node = styled
      }
      return node
    })
  /** Makes one element with the runs of a line in it. */
  const lineOf = (tag: string, spans: readonly WikiSpan[]): HTMLElement => {
    const line = make(tag, '')
    line.append(...spanNodes(spans))
    return line
  }
  /** Makes one row of a table. */
  const rowOf = (tag: string, cells: readonly WikiSpan[][]): HTMLElement => {
    const row = make('tr', '')
    row.append(...cells.map((cell) => lineOf(tag, cell)))
    return row
  }
  /** Makes an element that holds blocks: a quote or an item of a list. */
  const holderOf = (tag: string, blocks: readonly WikiBlock[]): HTMLElement => {
    const holder = make(tag, '')
    holder.append(...blocks.map(blockElement))
    return holder
  }
  /** Makes a list; one that begins with a number counts on from it. */
  const listOf = (
    items: readonly WikiBlock[][],
    start: number | undefined,
  ): HTMLElement => {
    const list = make(start === undefined ? 'ul' : 'ol', '')
    if (start !== undefined) list.setAttribute('start', String(start))
    list.append(...items.map((blocks) => holderOf('li', blocks)))
    return list
  }
  /** Makes the element of one block. These kinds are all there are, so nothing a model writes makes another element. */
  const blockElement = (block: WikiBlock): HTMLElement => {
    switch (block.kind) {
      case 'paragraph':
        return lineOf('p', block.spans)
      case 'heading':
        // The question is a heading of the third level, so the answer's own begin below it.
        return lineOf(`h${Math.min(6, block.level + 3)}`, block.spans)
      case 'list':
        return listOf(block.items, block.start)
      case 'quote':
        return holderOf('blockquote', block.blocks)
      case 'code': {
        const code = make('pre', '')
        code.append(make('code', '', block.text))
        return code
      }
      case 'table': {
        const table = make('table', '')
        const rows = block.rows.map((cells) => rowOf('td', cells))
        table.append(rowOf('th', block.header), ...rows)
        return table
      }
    }
  }
  /** Draws an answer, or what came to it: a block that did not change keeps its element, and with it the focus and the selection of the learner. */
  const showBlocks = (
    answer: HTMLElement,
    before: readonly WikiBlock[],
    blocks: readonly WikiBlock[],
  ): void => {
    const firstChanged = blocks.findIndex(
      (block, index) => JSON.stringify(block) !== JSON.stringify(before[index]),
    )
    const kept = firstChanged < 0 ? blocks.length : firstChanged
    for (const element of [...answer.children].slice(kept)) element.remove()
    answer.append(...blocks.slice(kept).map(blockElement))
  }

  /** Makes the links to the cited lines of one file: `src/rows.ts:21, 30`. */
  const sourceItem = ({
    path,
    lines,
  }: WikiTurnView['sources'][number]): HTMLElement => {
    const item = make('li', '')
    for (const [index, { label, uri }] of lines.entries()) {
      const link = make('a', '', index === 0 ? `${path}:${label}` : label)
      link.setAttribute('href', uri)
      if (index > 0) {
        link.setAttribute('aria-label', `${path}:${label}`)
        item.append(', ')
      }
      item.append(link)
    }
    return item
  }

  /**
   * Tells whether the reader has a section open: its page is this one, and its heading is the last that has reached the upper edge of the article. Where none has, it is what stands above the first heading, or the first section when it begins in the upper half of the window.
   * Why the scroll position: a reader mostly scrolls to a section, and only a link writes it into the address.
   */
  const isOpen = ({ address }: Explained): boolean => {
    const [path = '', id] = address.split('#').map(decodeURIComponent)
    const article = document.querySelector('.wiki-article')
    const isThisPage =
      decodeURIComponent(page.location.pathname) ===
      settings.readerPrefix + path
    if (!article || !isThisPage) return false
    // In a narrow window the page scrolls as a whole, and the article begins above it.
    const edge =
      Math.max(0, article.getBoundingClientRect().top) + HEADING_REACH_PX
    const topOf = (heading: Element): number =>
      heading.getBoundingClientRect().top
    // A section begins at a heading of the list "On this page"; another one stands inside a section.
    const listed = new Set(
      Array.from(
        document.querySelector('.outline')?.querySelectorAll('a') ?? [],
        (link) => link.getAttribute('href'),
      ),
    )
    const headings = [...article.querySelectorAll('h2[id],h3[id]')].filter(
      // One in a closed disclosure is drawn nowhere.
      (heading) =>
        listed.has(`#${heading.id}`) && heading.getClientRects().length > 0,
    )
    const reached = headings.findLast((heading) => topOf(heading) <= edge)
    if (reached) return reached.id === id
    const [first] = headings
    const isFirstInSight =
      first !== undefined && topOf(first) < page.innerHeight / 2
    return id === undefined || (isFirstInSight && first.id === id)
  }
  /** Names the sections that explain the cited lines, without the one the reader has open: they asked while they read it, so it alone leads nowhere new. It is named when there is no other. */
  const showExplained = (
    line: HTMLElement,
    { explainedIn, explainedInLanguage }: WikiTurnView,
  ): void => {
    const elsewhere = explainedIn.filter((section) => !isOpen(section))
    const named = elsewhere.length ? elsewhere : explainedIn
    const links = named
      .slice(0, settings.explainedInLimit)
      .map(({ address, label }) => {
        const link = make('a', '', label)
        link.setAttribute('href', settings.readerPrefix + address)
        // The names are the Wiki's; the words around them are the reader's own.
        if (explainedInLanguage) link.setAttribute('lang', explainedInLanguage)
        return link
      })
    line.replaceChildren(
      ...links.flatMap((link, index) => [
        index === 0 ? 'Explained in: ' : ' · ',
        link,
      ]),
    )
  }

  /** Fills a list with new items when what it lists changed. */
  const showList = <Entry>(
    list: HTMLElement,
    before: readonly Entry[],
    entries: readonly Entry[],
    itemOf: (entry: Entry) => HTMLElement,
  ): void => {
    if (JSON.stringify(before) !== JSON.stringify(entries))
      list.replaceChildren(...entries.map(itemOf))
  }
  /** Puts a turn on the page, or what changed of it. Parts that did not change stay, with the focus and the selection in them. */
  const showTurn = (view: WikiTurnView): void => {
    const known = shown.get(view.id)
    const turn = known ?? makeTurn(view)
    const before = known
      ? known.view
      : { blocks: [], sources: [], explainedIn: [], notes: [], gaps: [] }
    const noteItem = (note: string): HTMLElement => make('li', '', note)
    const wasRunning = known !== undefined && known.view.state === 'running'
    turn.view = view
    turn.article.setAttribute('data-state', view.state)
    turn.state.textContent = stateSentence(turn)
    showBlocks(turn.answer, before.blocks, view.blocks)
    showList(turn.notes, before.notes, view.notes, noteItem)
    // Drawn when it comes and not at each scroll, so a link stays under the pointer.
    if (JSON.stringify(before.explainedIn) !== JSON.stringify(view.explainedIn))
      showExplained(turn.explained, view)
    showList(turn.sources, before.sources, view.sources, sourceItem)
    showList(turn.gaps, before.gaps, view.gaps, noteItem)
    turn.basisLine.textContent = view.basis
    turn.basis.hidden = view.basis === ''
    // Text is coming, so the editor asks for nothing any more; the sentence about it leaves the learner's sight.
    if (view.blocks.length) status.setAttribute('data-codebook-quiet', '')
    tellEndOnce(view, wasRunning)
  }
  /** Tells the end of a question this page saw running, or asked and sees complete at once; a turn of before is no news. */
  const tellEndOnce = (view: WikiTurnView, wasRunning: boolean): void => {
    const isAsked = asked !== undefined && view.id === asked.turn
    if (isAsked) asked = undefined
    if ((wasRunning || isAsked) && view.state !== 'running') tellEnd(view)
  }
  /** Makes the article of a new turn, empty but for its question. */
  const makeTurn = (view: WikiTurnView): ShownTurn => {
    const article = make('article', 'wiki-turn')
    const question = make('p', 'wiki-question', view.question)
    question.setAttribute('role', 'heading')
    question.setAttribute('aria-level', '3')
    const turn: ShownTurn = {
      view,
      startedAtMs: page.performance.now() - (view.elapsedMs ?? 0),
      article,
      state: make('p', 'wiki-turn-state'),
      answer: make('div', 'wiki-answer'),
      notes: make('ul', 'wiki-notes'),
      explained: make('p', 'wiki-explained'),
      basis: make('details', 'wiki-basis'),
      basisLine: make('summary', ''),
      sources: make('ul', 'wiki-sources'),
      gaps: make('ul', 'wiki-gaps'),
    }
    turn.sources.setAttribute('aria-label', 'Cited source lines')
    turn.gaps.setAttribute('aria-label', 'What was not read')
    // The answer links each line it rests on, so the list of files waits for a press.
    turn.basis.append(turn.basisLine, turn.sources, turn.gaps)
    article.append(
      question,
      turn.state,
      turn.answer,
      turn.notes,
      turn.explained,
      turn.basis,
    )
    turnList.append(article)
    shown.set(view.id, turn)
    return turn
  }
  /** Tells a screen reader how a question ended, and gives a question that got no answer back to an empty field. */
  const tellEnd = (view: WikiTurnView): void => {
    const count = view.sources.length
    const answered = `Answer ready, ${count} ${count === 1 ? 'source' : 'sources'}.`
    const turn = shown.get(view.id)
    // A turn that says more than its state, such as why it is not shown, is told in its own words.
    announce((turn && stateSentence(turn)) || answered, true)
    if (view.state === 'failed' && !view.blocks.length && !field.value)
      field.value = view.question
  }

  /** Brings the page to what the reader answered. */
  const take = (answer: WikiConversationAnswer): void => {
    const isFirst = revision < 0
    const wasAtEnd = isAtEnd()
    const countBefore = shown.size
    for (const [id, turn] of shown)
      if (!answer.turnIds.includes(id)) {
        turn.article.remove()
        shown.delete(id)
      }
    for (const view of answer.turns) showTurn(view)
    revision = answer.revision
    const count = shown.size
    foldButton.textContent = `Conversation · ${count} ${count === 1 ? 'question' : 'questions'}`
    section.hidden = count === 0
    if (count > 0) composer.setAttribute('data-codebook-has-turns', '')
    else composer.removeAttribute('data-codebook-has-turns')
    showButton()
    showSeconds()
    // A look that found nothing new leaves the learner where they read.
    const hasNews = answer.turns.length > 0 || shown.size !== countBefore
    if (isFirst || (hasNews && wasAtEnd)) showNewest()
  }
  /** Makes the form's button say and do what fits: **Stop** while a question runs. An empty field would hold a submit back, so **Stop** is no submit. */
  const showButton = (): void => {
    const isRunning = runningTurn() !== undefined
    submit.setAttribute('type', isRunning ? 'button' : 'submit')
    submit.textContent = isRunning ? 'Stop' : askLabel
  }

  /** Asks the reader for the conversation, and again as long as a question runs; the reader answers when something changed. */
  const look = async (): Promise<void> => {
    try {
      do {
        isLookWanted = false
        const response = await page.fetch(
          `${settings.readerPrefix}${settings.routes.conversation}?after=${revision}`,
        )
        if (!response.ok) throw new Error(GONE_SENTENCE)
        take(await response.json())
        failedReads = 0
      } while (isLookWanted || runningTurn())
      waitForNextLook()
    } catch {
      failedReads += 1
      if (failedReads <= settings.retryLimit)
        page.setTimeout(() => void follow(), settings.retryMs)
      else loseReader()
    }
  }
  /** Looks again after a while, as long as there are turns to show. */
  const waitForNextLook = (): void => {
    page.clearTimeout(idleTimer)
    if (shown.size > 0)
      idleTimer = page.setTimeout(() => void follow(), settings.idleMs)
  }
  /** Brings the page up to date and keeps it so while a question runs. A call during a look makes that one look once more, because it may have been answered before what the caller did. */
  const follow = (): Promise<void> => {
    isLookWanted = true
    looking ??= look().finally(() => {
      looking = undefined
    })
    return looking
  }
  /** Ends the wait for a reader that is gone: its editor was closed, or the Wiki was opened again elsewhere. */
  const loseReader = (): void => {
    const turn = runningTurn()
    // The reader took the question and was gone before it showed the turn: the learner gets their words back.
    if (asked && !field.value) field.value = asked.question
    if (asked) announce(GONE_SENTENCE)
    asked = undefined
    // A publish can keep the reader from answering for a moment, so the page goes on looking now and then.
    waitForNextLook()
    if (!turn) return
    showTurn({ ...turn.view, state: 'stopped', note: GONE_SENTENCE })
    showButton()
    announce(GONE_SENTENCE, true)
  }

  /** Sends the question in the field. It stays there until the reader took it. */
  const sendQuestion = async (question: string): Promise<void> => {
    // The first question may make the editor ask for consent, so the learner reads that; later the running turn says enough.
    if (shown.size === 0) announce(settings.firstQuestionStatus)
    else announce('Asking the editor model…', true)
    try {
      const { turn } = await send(settings.routes.ask, { question })
      asked = { turn, question }
      // What was typed since is another question.
      if (field.value.trim() === question) field.value = ''
      failedReads = 0
      setFolded(false)
      // The learner asked, so the newest turn is what they want to see.
      turnList.scrollTop = turnList.scrollHeight
      void follow()
    } catch (error) {
      announce(error instanceof Error ? error.message : GONE_SENTENCE)
    }
  }
  /** Sends the question once, however often the button is pressed. */
  const ask = (): void => {
    const question = field.value.trim()
    if (!question) return
    sending ??= sendQuestion(question).finally(() => {
      sending = undefined
    })
  }
  /** Runs a press that changes the conversation and tells why it did not. */
  const change = async (route: string, body: object): Promise<boolean> => {
    try {
      await send(route, body)
      await follow()
      return true
    } catch (error) {
      announce(error instanceof Error ? error.message : GONE_SENTENCE)
      return false
    }
  }
  const clear = async (): Promise<void> => {
    if (!(await change(settings.routes.clear, {}))) return
    announce('Conversation cleared.', true)
    field.focus()
  }

  const foldButton = makeButton('wiki-conversation-fold', '', () =>
    setFolded(!turnList.hidden),
  )
  bar.append(
    foldButton,
    makeButton(
      'wiki-conversation-clear',
      'Clear conversation',
      () => void clear(),
    ),
  )
  section.append(bar, turnList)
  form.parentNode?.insertBefore(section, form)
  setFolded(wasFolded())
  form.addEventListener(
    'submit',
    (event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      ask()
    },
    true,
  )
  submit.addEventListener('click', () => {
    const turn = runningTurn()
    // Without a running question the press submits the form.
    if (turn) void change(settings.routes.stop, { turn: turn.view.id })
  })
  // Another tab may have asked meanwhile; a page without a running question holds no connection that would tell.
  page.addEventListener('focus', () => void follow())
  void follow()
}
