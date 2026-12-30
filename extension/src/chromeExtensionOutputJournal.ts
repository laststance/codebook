import type { ExtensionBrowserContext } from './chromeExtensionContracts'
import {
  EXTENSION_OUTPUT_EVENT_LIMIT,
  PROCESS_OUTPUT_EVENT_LIMIT_CHARS,
  REDACTION_MASK,
} from './constants'
import { maskSecretShapesInOutput } from './utils/maskSecretShapesInOutput'
import { redactSecretText } from './utils/redactSecretText'
import { hidePrivateRoots, type CauseRoots } from './utils/sanitizeCause'
import type { ShapedLiteralsCarry } from './utils/secretShapes'

/**
 * Journals the console output of an extension run's page and service worker as `chrome-extension.output` events, bounded by count and size (C3, ER10).
 * Created by the extension debugger; fed by the DAP `output` events its tracker sees. The text is masked (the Cookie, Authorization and header-list shapes first, as in a server's output, so `console.log(document.cookie)` is masked; then the credential patterns), private roots are hidden, then it is cut, so a secret split by the cut cannot survive; after {@link EXTENSION_OUTPUT_EVENT_LIMIT} events one `chrome-extension.output-dropped` event carries the count of the rest.
 *
 * @example
 * const journal = new ExtensionOutputJournal(record, roots)
 * journal.add('service-worker', 'View mode: Popup\n')
 * journal.finish() // journals the dropped count when output was dropped
 */
export class ExtensionOutputJournal {
  private journaled = 0
  private dropped = 0
  /** Per context: whether its last journaled text ended right after a quoted secret header name or inside its array, how deep that array is and which position the next element of its list takes, so a header list printed over several events keeps its pairing. */
  private readonly headerListCarry = new Map<
    ExtensionBrowserContext,
    ShapedLiteralsCarry
  >()

  constructor(
    private readonly record: (type: string, detail?: unknown) => unknown,
    private readonly roots: CauseRoots,
    /** Hides the values that the learner typed, before a line is cut. */
    private readonly maskKnown: (text: string) => string = (text) => text,
  ) {}

  /**
   * Journals one output event of a context, or counts it as dropped past the cap.
   * @param context - The context whose thread printed.
   * @param raw - The raw output text.
   */
  add(context: ExtensionBrowserContext, raw: string): void {
    const text = this.maskKnown(raw)
    // Past the cap only the count grows.
    if (this.journaled >= EXTENSION_OUTPUT_EVENT_LIMIT) {
      this.dropped += 1
      return
    }
    this.journaled += 1
    const carry = this.headerListCarry.get(context)
    const shaped = maskSecretShapesInOutput(
      text,
      carry?.afterHeaderName ?? false,
      REDACTION_MASK,
      carry?.headerArrayDepth ?? 0,
      carry?.listIndex,
    )
    this.headerListCarry.set(context, {
      afterHeaderName: shaped.afterHeaderName,
      headerArrayDepth: shaped.headerArrayDepth,
      listIndex: shaped.listIndex,
    })
    const hidden = hidePrivateRoots(redactSecretText(shaped.text), this.roots)
    this.record('chrome-extension.output', {
      context,
      text: hidden.slice(0, PROCESS_OUTPUT_EVENT_LIMIT_CHARS),
    })
  }

  /** Journals the dropped count once, when output was dropped; later calls journal nothing more. */
  finish(): void {
    if (this.dropped === 0) return
    this.record('chrome-extension.output-dropped', { count: this.dropped })
    this.dropped = 0
  }
}
