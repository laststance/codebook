import type {
  SummaryPartReport,
  SummaryPartRequest,
} from '../studyWorkspace/summaryPartMessages'

/** The editor API of a webview page. */
interface EditorPageApi {
  postMessage(message: unknown): void
  getState(): unknown
  setState(state: unknown): void
}

/** What the page of the Application pane offers to the script that runs first in the summary's frame ({@link installSummaryFrame}). */
export interface SummaryFrameHost {
  /** The editor API the Learning summary's own page takes. */
  api: EditorPageApi
  /** Told when the frame got the keyboard. */
  frameEntered(): void
}

/** What {@link withSummaryPart} hands to {@link installSummaryPart}. */
export interface SummaryPartOptions {
  /** The global the frame finds its {@link SummaryFrameHost} under. */
  hostName: string
  /** The nonce the frame's page has. */
  nonce: string
  /** How much of the pane the summary may take, from and to. */
  minShare: number
  maxShare: number
  /** How far an arrow key moves the divider. */
  shareStep: number
  words: { show: string; hide: string; showName: string; hideName: string }
}

/**
 * Runs the lower part of the Application pane's page in Cursor: the Learning summary's page in a frame of its own, its bar with **Hide** and the divider above it.
 *
 * Why a frame: the summary's page scrolls, measures and focuses as a whole document, and the application's page keeps its own script. The part stays hidden until the host sends the summary's page, so a pane without a summary looks as before.
 * Written into the page's head by {@link withSummaryPart}, so it runs before the application's script: the editor gives its API once, and both scripts need it. It uses only its parameters and the page's globals.
 *
 * @param page - The page's global object.
 * @param options - Names, bounds and words.
 * @example installSummaryPart(globalThis, options) // the part appears with the host's first `document`
 */
export function installSummaryPart(
  page: { acquireVsCodeApi(): EditorPageApi },
  options: SummaryPartOptions,
): void {
  const editorApi = page.acquireVsCodeApi()
  page.acquireVsCodeApi = (): EditorPageApi => editorApi
  /** Names this load of the page, so the host tells its messages from those of a page it wrote before. */
  const pageId = crypto.randomUUID()
  /** Tells the host something about the summary. @example report({ kind: 'page-ready' }) */
  const report = (content: SummaryPartReport['content']): void =>
    editorApi.postMessage({ type: 'codebook-summary', page: pageId, content })
  /** Finds an element of the part's own markup. @example element('summary-part') */
  const element = (id: string): HTMLElement => {
    const found = document.getElementById(id)
    if (!found) throw new Error(`The page has no ${id}.`)
    return found
  }
  let frame: HTMLIFrameElement | undefined
  /** Whether the summary, and not the application's part, had the keyboard last. */
  let isSummaryLast = false
  let share = 0
  /**
   * Gives the summary the keyboard, if this pane has it; its page puts it back on the control the learner left.
   * A request of the host or a page that was slow to load may come after the learner went to the chat: the keyboard stays there, and the summary has it once they come back to the pane.
   * @example giveSummaryKeyboard()
   */
  const giveSummaryKeyboard = (): void => {
    isSummaryLast = true
    if (document.hasFocus()) frame?.contentWindow?.focus()
  }
  /** Gives the application's part the keyboard, if this pane has it, and else once the learner comes back to the pane. @example giveApplicationKeyboard() // Codebook: Focus Application */
  const giveApplicationKeyboard = (): void => {
    isSummaryLast = false
    // The summary's frame, its divider or its button has it.
    if (!element('summary-part').contains(document.activeElement)) return
    const part = element('application-part')
    // Only for this press: a click on the application does not put a focus on its frame.
    part.tabIndex = -1
    part.focus({ preventScroll: true })
    part.addEventListener('blur', () => part.removeAttribute('tabindex'), {
      once: true,
    })
  }

  /** Gives the summary its share of the pane's height, within the bounds. @example setShare(0.5) */
  const setShare = (wanted: number): void => {
    share = Math.min(options.maxShare, Math.max(options.minShare, wanted))
    element('summary-part').style.setProperty('--summary-share', String(share))
    element('summary-divider').setAttribute(
      'aria-valuenow',
      String(Math.round(share * 100)),
    )
  }
  /** Shows the summary's page or its bar alone. @example setHidden(true) // the application gets the room */
  const setHidden = (isHidden: boolean): void => {
    document.body.classList.toggle('summary-hidden', isHidden)
    const toggle = element('summary-toggle')
    toggle.textContent = isHidden ? options.words.show : options.words.hide
    toggle.setAttribute(
      'aria-label',
      isHidden ? options.words.showName : options.words.hideName,
    )
    toggle.setAttribute('aria-expanded', String(!isHidden))
  }
  /** Takes the summary out of the pane: the replay was left, or the learner chose another place for it. @example withdraw() */
  const withdraw = (): void => {
    frame?.remove()
    frame = undefined
    isSummaryLast = false
    document.body.classList.remove('has-summary')
  }
  /** Puts the summary's page into a new frame. @example place({ kind: 'document', html, share: 0.5, isHidden: false, hadKeyboard: false }) */
  const place = (
    content: Extract<SummaryPartRequest['content'], { kind: 'document' }>,
  ): void => {
    withdraw()
    document.body.classList.add('has-summary')
    setShare(content.share)
    setHidden(content.isHidden)
    frame = document.createElement('iframe')
    frame.title = 'Learning summary'
    // The page is Codebook's own, sent by the extension; the policy it inherits runs only scripts with the pane's nonces.
    // eslint-disable-next-line browser-security/no-innerhtml -- a sanitizer would take out the page's script, which is what the frame is for.
    frame.srcdoc = content.html
    // The page before this one had the keyboard in its summary: the new one goes on there, if the pane still has it.
    if (content.hadKeyboard) frame.addEventListener('load', giveSummaryKeyboard)
    element('summary-place').append(frame)
  }
  /** What the requests do that name nothing but themselves. */
  const plainRequests = {
    withdraw,
    show: (): void => setHidden(false),
    keyboard: giveSummaryKeyboard,
    application: giveApplicationKeyboard,
  }
  /** Carries out one request of the host. @example carryOut({ kind: 'show' }) */
  const carryOut = (content: SummaryPartRequest['content']): void => {
    if (content.kind === 'document') return place(content)
    // `/` is the pane's own origin, which the frame shares.
    if (content.kind === 'message')
      return frame?.contentWindow?.postMessage(content.message, '/')
    plainRequests[content.kind]()
  }
  /** Says whether a message of the page's window is a request to this load of the page; the application's page gets its own messages through the same window. @example isRequest(event.data) */
  const isRequest = (message: unknown): message is SummaryPartRequest =>
    typeof message === 'object' &&
    message !== null &&
    Reflect.get(message, 'type') === 'codebook-summary' &&
    Reflect.get(message, 'page') === pageId
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (isRequest(event.data)) carryOut(event.data.content)
  })

  const frameHost: SummaryFrameHost = {
    api: {
      postMessage: (message): void => report({ kind: 'message', message }),
      getState: () => editorApi.getState(),
      setState: (state): void => editorApi.setState(state),
    },
    frameEntered: (): void => {
      isSummaryLast = true
    },
  }
  Reflect.set(page, options.hostName, frameHost)
  /** Notes that the learner went to the application's part or to a control of the bar. @example noteOwnPart() */
  const noteOwnPart = (): void => {
    isSummaryLast = false
  }
  document.addEventListener('pointerdown', noteOwnPart, {
    capture: true,
    passive: true,
  })
  document.addEventListener('focusin', noteOwnPart)
  // The editor gives the pane its keyboard back at this page, never in the frame, and names no control: the editor took the focus off as the learner left. A learner who comes from the summary to a control here has that control by the time this looks.
  window.addEventListener('focus', () =>
    setTimeout(() => {
      const isUnclaimed =
        document.hasFocus() && document.activeElement === document.body
      if (isSummaryLast && isUnclaimed) giveSummaryKeyboard()
    }),
  )

  /** Lets the learner move the divider with the pointer and with the arrow keys. @example installDivider() */
  const installDivider = (): void => {
    const divider = element('summary-divider')
    /** Keeps the share for the next replay. @example keepShare() */
    const keepShare = (): void => report({ kind: 'share', share })
    divider.addEventListener('pointerdown', (event) => {
      divider.setPointerCapture(event.pointerId)
      event.preventDefault()
      divider.focus()
    })
    divider.addEventListener('pointermove', (event) => {
      if (divider.hasPointerCapture(event.pointerId))
        setShare(1 - event.clientY / window.innerHeight)
    })
    divider.addEventListener('lostpointercapture', keepShare)
    const steps = new Map([
      ['ArrowUp', options.shareStep],
      ['ArrowDown', -options.shareStep],
    ])
    divider.addEventListener('keydown', (event) => {
      const step = steps.get(event.key)
      if (step === undefined) return
      event.preventDefault()
      setShare(share + step)
      keepShare()
    })
  }
  document.addEventListener('DOMContentLoaded', () => {
    installDivider()
    element('summary-toggle').addEventListener('click', () => {
      const isHidden = !document.body.classList.contains('summary-hidden')
      setHidden(isHidden)
      report({ kind: 'hidden', isHidden })
    })
    report({ kind: 'page-ready' })
  })
}
