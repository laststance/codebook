import * as vscode from 'vscode'

import {
  type SummaryPartRequest,
  summaryPartReportSchema,
} from './summaryPartMessages'
import type { SummarySurface } from './summarySurfaces'

/** The Application pane, as far as the Learning summary in it needs it. */
type ApplicationPane = Pick<
  vscode.WebviewPanel,
  'visible' | 'onDidChangeViewState' | 'onDidDispose'
> & { webview: Pick<vscode.Webview, 'postMessage' | 'onDidReceiveMessage'> }

/** Where the learner's share of the pane is kept. */
interface SummaryShareStore {
  read(): number
  keep(share: number): void
}

/**
 * The Learning summary in the lower part of the Application pane, with the members the reader uses of the summary's own view, so that the reader need not know which of the two it draws in.
 *
 * Why: Cursor gives an extension no place beside its Agent chat, and its left side bar shows Run and Debug during a replay. {@link SummarySurfaces} makes one for each Application pane in Cursor.
 * The pane's page is written again for each replay and its lower part with it: each page names itself (`page-ready`), gets the summary's page then, and messages of an earlier page are dropped.
 * Who has the keyboard is told by the page that is drawn now: with a new page the last report of the old one counts no more, and the new one reports as soon as it has it.
 *
 * @example
 * const summary = new SummaryInApplicationPane(panel, shares)
 * summary.webview.html = summaryFrameHtml(nonce) // stands below the application as soon as the pane's page is there
 */
export class SummaryInApplicationPane implements SummarySurface {
  private readonly messages = new vscode.EventEmitter<unknown>()
  private readonly visibility = new vscode.EventEmitter<void>()
  private readonly disposal = new vscode.EventEmitter<void>()
  readonly onDidChangeVisibility = this.visibility.event
  readonly onDidDispose = this.disposal.event
  readonly webview: SummarySurface['webview']
  /** The load of the pane's page that is there now. */
  private page?: string
  /** The Learning summary's page; empty while the pane shows none. */
  private html = ''
  /** Whether the summary's page runs in the pane's present page. */
  private isLoaded = false
  /** Whether the learner hid the summary; it lasts until the summary is asked for again. */
  private isHidden = false
  /** Whether the next page puts the keyboard into the summary, if the pane has it: it stood there last, or was asked for while no page could take it. */
  private hadKeyboard = false
  private wasVisible = false

  constructor(
    private readonly pane: ApplicationPane,
    private readonly shares: SummaryShareStore,
  ) {
    const html = (): string => this.html,
      load = (page: string): void => this.load(page)
    this.webview = {
      get html() {
        return html()
      },
      set html(page) {
        load(page)
      },
      onDidReceiveMessage: this.messages.event,
      postMessage: (message) => this.request({ kind: 'message', message }),
    }
    pane.webview.onDidReceiveMessage((message) => this.receive(message))
    pane.onDidChangeViewState(() => this.noteVisibility())
    pane.onDidDispose(() => {
      this.page = undefined
      this.isLoaded = false
      this.disposal.fire()
    })
  }

  /** Whether the learner can see the summary: its page runs, the learner did not hide it, and no tab stands in front of the pane. A summary that loads or cannot load counts as not shown, so no recorded moment waits for it. */
  get visible(): boolean {
    return this.isLoaded && !this.isHidden && this.pane.visible
  }

  /** Whether the pane stands in front of its group, so that the summary can be shown now. */
  get isPaneInFront(): boolean {
    return this.pane.visible
  }

  /** Shows a summary the learner had hidden. @example summary.show() */
  show(): void {
    this.isHidden = false
    void this.request({ kind: 'show' })
    this.noteVisibility()
  }

  /** Puts the keyboard into the summary, if the pane has it by then; a page that is still loading gets the request with the summary. @example summary.takeKeyboard() */
  takeKeyboard(): void {
    if (!this.isLoaded) this.hadKeyboard = true
    void this.request({ kind: 'keyboard' })
  }

  /** Puts the keyboard into the application's part, also when it stood in the summary last. @example summary.giveKeyboardToApplication() */
  giveKeyboardToApplication(): void {
    this.hadKeyboard = false
    void this.request({ kind: 'application' })
  }

  /** Lets go of the pane's page, which is about to be written again: nothing it said counts any more. @example summary.expectPage() */
  expectPage(): void {
    this.page = undefined
    this.isLoaded = false
    this.forgetKeyboard()
    this.noteVisibility()
  }

  /** Tells the reader that no page has the keyboard in the summary: the old page went without a word, and the new one reports when it has it. */
  private forgetKeyboard(): void {
    if (this.hadKeyboard)
      this.messages.fire({ type: 'pane-focus', focused: false })
  }

  /** Takes the summary's page, or an empty text, which takes the summary out of the pane. */
  private load(html: string): void {
    this.html = html
    this.isLoaded = false
    this.hadKeyboard = false
    this.isHidden &&= html !== ''
    this.sendDocument()
    this.noteVisibility()
  }

  /** Gives the pane's present page what stands in its lower part. */
  private sendDocument(): void {
    void this.request(
      this.html
        ? {
            kind: 'document',
            html: this.html,
            share: this.shares.read(),
            isHidden: this.isHidden,
            hadKeyboard: this.hadKeyboard,
          }
        : { kind: 'withdraw' },
    )
  }

  /** Asks something of the pane's present page. @returns Whether the page got it; `false` while the pane has none. */
  private async request(
    content: SummaryPartRequest['content'],
  ): Promise<boolean> {
    const { page } = this
    if (!page) return false
    const request: SummaryPartRequest = {
      type: 'codebook-summary',
      page,
      content,
    }
    try {
      return await this.pane.webview.postMessage(request)
    } catch {
      // A pane that closes takes no message.
      return false
    }
  }

  /** Takes a message of the pane; those of the application and of an earlier page are not the summary's. */
  private receive(value: unknown): void {
    const report = summaryPartReportSchema.safeParse(value)
    if (!report.success) return
    const { page, content } = report.data
    if (content.kind === 'page-ready') {
      // Also for a page the editor loaded again by itself.
      this.expectPage()
      this.page = page
      this.sendDocument()
      return
    }
    if (page !== this.page) return
    if (content.kind === 'message') this.hear(content.message)
    else if (content.kind === 'share') this.shares.keep(content.share)
    else {
      this.isHidden = content.isHidden
      this.noteVisibility()
    }
  }

  /** Passes on what the summary's page says, and notes what this class has to know of it: that the page runs, and whether it has the keyboard. */
  private hear(message: unknown): void {
    const type = fieldOf(message, 'type')
    if (type === 'ready') {
      this.isLoaded = true
      this.hadKeyboard = false
      this.noteVisibility()
    }
    if (type === 'pane-focus')
      this.hadKeyboard = fieldOf(message, 'focused') === true
    this.messages.fire(message)
  }

  /** Tells the reader when the summary came or went. */
  private noteVisibility(): void {
    if (this.visible === this.wasVisible) return
    this.wasVisible = this.visible
    this.visibility.fire()
  }
}

/** Reads one field of a message whose shape is not checked yet. @example fieldOf({ type: 'ready' }, 'type') // => 'ready' */
function fieldOf(message: unknown, name: string): unknown {
  return typeof message === 'object' && message !== null
    ? Reflect.get(message, name)
    : undefined
}
