/**
 * Stated limits of the in-page observer (what it cannot verify, so a green gate does not claim it):
 * - Canvas text is checked only through `fillText` and `strokeText` (2D and offscreen contexts, in every same-origin realm reached by the observer); WebGL, `drawImage` of pre-rendered images, a draw made in a frame before the observer first reaches it and a draw in a realm that keeps those methods from being replaced (a frozen prototype) are not checked.
 * - A value that a script shows, in a text control or by a style change, and removes again within a single paint is not seen: the controls and, while text holds the value off the screen, the rendered text are read once before each paint.
 * - Attributes are checked (CSS `attr()` content, `title` tooltips), but CSS `content` with a literal string in a stylesheet the page builds is not.
 * - Closed shadow roots have no readable content. A frame from another origin has none either: while one is drawn after a secret was sent, images are withheld as `drop-cross-origin-frame` (a gap, never a failure); one that navigates to another origin is noticed at the next check, and its start is dated to the last full check that saw none.
 *
 * The secret frame gate's invariant (every branch of the in-page observer and of the image paths below is checked against it):
 * while armed, and after a document replacement, an image passes only if a verification that answered after its capture time shows no armed control, and no other control or rendered text, showed the secret then.
 * A time that no verification covers (an observer that never answered, the gap between the last answer and a document's replacement) is not safe; it is a gap, not a pass.
 * Every image of a run that has a gate, stream frame or stop capture, asks the gate, armed or not, and reaches the recorder in the order it arrived.
 *
 * While the page's main frame waits for its next document Chrome answers no question ({@link SecretFrameGate.awaitDocument}): images of that time are withheld and nothing is asked; the silence is no failure, because it says nothing about the control. The checks go on with the next document.
 *
 * An error page of the application is withheld whether the gate is armed or not ({@link SecretFrameGate.withholdErrorPage}): it can print the cookies of the learner's session, which nobody typed and no observer knows.
 *
 * So is another site that the page leads over ({@link SecretFrameGate.withholdOtherSite}). The gate asks nothing there, and a typed value goes only to a document that was looked at before ({@link SecretFrameGateOptions.evaluateInOwnDocument}).
 */
import {
  ERROR_PAGE_NOTICE_MARGIN_MS,
  OTHER_SITE_MARGIN_MS,
  SECRET_FRAME_EMBEDDED_DOCUMENT_SELECTOR,
  SECRET_FRAME_MARGIN_MS,
  SECRET_FRAME_RETIRED_INTERVALS_MAX,
  SECRET_FRAME_MIN_VERIFICATION_INTERVAL_MS,
  SECRET_FRAME_SUMMARY_INTERVAL_MS,
  SECRET_FRAME_MAX_REPLACEMENTS_IN_A_ROW,
  SECRET_FRAME_OBSERVER_GLOBAL,
  SECRET_FRAME_OBSERVER_INTERVALS_MAX,
  SECRET_FRAME_OBSERVER_TIMEOUT_MS,
  SECRET_FRAME_VALUE_COPY_MIN_CHARS,
} from '../constants'
import { isKeptHidden } from '../utils/amongShownElements'

import { coalesceOldestIntervals } from './utils/coalesceOldestIntervals'
import { WithheldTimes } from './withheldTimes'

/** Why the gate stopped letting images through for the rest of the run. */
export type SecretFrameFailureReason =
  | 'control-not-password'
  | 'control-replaced'
  | 'value-copied-to-text'
  | 'observer-unanswered'

/** Why an image was withheld: the gate could not call it safe, a frame it cannot read was drawn, the application answered with an error page, or the page was on another site. */
export type SecretFrameWithholdReason =
  'secret-not-verified' | 'cross-origin-frame' | 'error-page' | 'another-site'

/** The gate's answer for one image: `pass`, or a withheld verdict. Callers test `!== 'pass'`, never `=== 'drop'`. */
export type SecretFrameVerdict =
  | 'pass'
  | 'drop'
  | 'drop-cross-origin-frame'
  | 'drop-error-page'
  | 'drop-another-site'

/** The reason a withheld verdict stands for. */
export const WITHHOLD_REASON_OF_VERDICT: Readonly<
  Record<Exclude<SecretFrameVerdict, 'pass'>, SecretFrameWithholdReason>
> = {
  drop: 'secret-not-verified',
  'drop-cross-origin-frame': 'cross-origin-frame',
  'drop-error-page': 'error-page',
  'drop-another-site': 'another-site',
}

/** The verdict each reason to withhold an image is told by. */
const VERDICT_OF_WITHHOLD_REASON: Readonly<
  Record<SecretFrameWithholdReason, Exclude<SecretFrameVerdict, 'pass'>>
> = {
  'secret-not-verified': 'drop',
  'cross-origin-frame': 'drop-cross-origin-frame',
  'error-page': 'drop-error-page',
  'another-site': 'drop-another-site',
}

/** What the in-page observer reports on one verification. */
type ObserverReport = {
  /** The page clock (ms since the epoch) when the report was made. */
  now: number
  /** When the control became unsafe and has not been safe since, or `null`. */
  open: number | null
  /** The closed unsafe intervals `[from, to]` (page clock, ms), most recent last. */
  unsafe: [number, number][]
  /** The first reason the control became unsafe, if it ever did. */
  reason?: SecretFrameFailureReason
  /** When a drawn frame from another origin appeared and has not left since (backdated to the last full check that saw none), or `null`. */
  crossOriginOpen?: number | null
  /** The closed intervals `[from, to]` (page clock, ms) a frame from another origin was drawn, most recent last; past {@link SECRET_FRAME_OBSERVER_INTERVALS_MAX} the oldest one spans several. */
  crossOrigin?: [number, number][]
}

/** The gate's counts since its last summary; a journal receives this instead of one event per verification or dropped image. */
export type SecretFrameGateSummary = {
  /** When the counted interval began (host clock, ms since the epoch). */
  sinceMs: number
  /** When it ended. */
  untilMs: number
  /** Verification requests sent to the page. */
  verifications: number
  /** Verifications the page did not answer. */
  failures: number
  /** Images of an armed gate let through. */
  passes: number
  /** Images of an armed or released gate withheld. */
  drops: number
  /** Of the drops, those for a drawn frame from another origin. */
  crossOriginDrops: number
}

/** What a consumer of the gate supplies: one way to evaluate an expression in the page. */
type SecretFrameGateOptions = {
  /**
   * Evaluates a JavaScript expression in the page and returns its JSON value.
   * @throws When the page cannot answer.
   */
  evaluate(expression: string, timeoutMs: number): Promise<unknown>
  /**
   * Evaluates an expression that holds what the learner typed, in the one document that was looked at and is the application's: a navigation in between leaves it without an answer, and the value reaches no other page. Left out, {@link evaluate} takes it: by a caller whose page cannot leave the application.
   * @returns The expression's JSON value; `undefined` when the page shows another site.
   * @throws When the page cannot answer, or the document went meanwhile.
   */
  evaluateInOwnDocument?(
    expression: string,
    timeoutMs: number,
  ): Promise<unknown>
  /** Called once, when the gate first concludes the control was or may have been visible; the run fails with `SECRET_BECAME_VISIBLE`. */
  onFailure?: (reason: SecretFrameFailureReason) => void
  /** Records a dropped image as an unrecorded gap (the recorder's 4A path). Optional. */
  onDrop?: (detail: {
    kind: 'frame' | 'capture'
    atMs: number
    reason: SecretFrameWithholdReason
  }) => void
  /** Receives the counts of an interval of at least {@link SECRET_FRAME_SUMMARY_INTERVAL_MS}, and the rest on {@link SecretFrameGate.flushSummary}. Optional. */
  onSummary?: (summary: SecretFrameGateSummary) => void
}

/**
 * Runs inside the page: watches one password control and keeps a record of the times it was not safe to draw.
 * Injected as source text by {@link SecretFrameGate.arm}; it must stay self-contained.
 * The page is unsafe while the armed element is connected but no longer a `password` control (whatever its selector matches now: the selector only serves to notice a replacement), while any other non-password control that is drawn on screen holds its last value (a replacement that shows it; a hidden twin of the control shows nothing), while that value appears in the page's rendered text or in element attributes more often than when the value arrived, and after any canvas text call that holds it (text the page already showed, such as a "Forgot password?" label, is no copy). A check that an error of the page ends early vouches for nothing: the time since the last full check that saw the page safe is unsafe (`observer-unanswered`). A control removed from the page, as a sign-in form that unmounts after its submit, or replaced by another password control shows nothing and stays safe.
 * @param selector - The control's selector, or `null` in a document that replaced the one the learner typed in: there is no password control to watch, the value was never page text there (its baseline is zero), and only copies in rendered text and in plain controls are checked.
 * @param globalName - The page global the record is kept under.
 * @param copyMinChars - The shortest value checked for a copy into visible text.
 * @param embeddedDocumentSelector - The elements that hold another document; one whose document the page cannot read counts as an unreadable frame, and while one is drawn the observer keeps a cross-origin interval.
 * @param secretValue - The value the learner will type, when the caller has it: its occurrences in the rendered text are counted now, before the value is sent, so the baseline never depends on whether a page handler registered earlier copies the typed value first. Kept only inside this observer.
 * @param isHidden - {@link isKeptHidden}, as the page has it.
 * @param intervalsMax - How many intervals of each kind a report holds ({@link SECRET_FRAME_OBSERVER_INTERVALS_MAX}); the cross-origin record merges its oldest instead of dropping them.
 * @returns `{ ok: true }` once watching, or the reason the control is not a password control now.
 */
// Coverage: this function never runs in Node. Its source text is sent to the page and runs there, so Node's coverage reads every line as missed. Its tests run it in a real headless Chrome (secretFrameGate.test.ts), and each protection has a test that fails when it is switched off in the compiled text.
/* c8 ignore start */
function installSecretFrameObserver(
  selector: string | null,
  globalName: string,
  copyMinChars: number,
  secretValue: string | undefined,
  embeddedDocumentSelector: string,
  intervalsMax: number,
  isHidden: typeof isKeptHidden,
):
  | { ok: true; origin: number }
  | { ok: false; reason: SecretFrameFailureReason } {
  // The one element a selector matches now, or `undefined` when it matches none or several. What React keeps hidden is not meant, as for the operation that types into the control; the checks below still read it.
  const onlyMatch = (query: string): Element | undefined => {
    const matches = Array.from(document.querySelectorAll(query)).filter(
      (element) => !isHidden(element),
    )
    return matches.length === 1 ? matches[0] : undefined
  }
  // The control to watch: `undefined` in a replacing document, which has none; `null` when the selector does not match exactly one password control now.
  const findArmedControl = (): HTMLInputElement | null | undefined => {
    if (selector === null) return undefined
    const found = onlyMatch(selector)
    return found instanceof HTMLInputElement && found.type === 'password'
      ? found
      : null
  }
  const node = findArmedControl()
  if (node === null) return { ok: false, reason: 'control-not-password' }
  const state: {
    open: number | null
    unsafe: [number, number][]
    reason?: SecretFrameFailureReason
    /** When a full check last saw the page safe; the observer's start before any. */
    clearSinceMs: number
    /** When a check of either kind last saw nothing unsafe among what the check before each paint reads; the observer's start before any. */
    paintClearSinceMs: number
  } = {
    open: null,
    unsafe: [],
    clearSinceMs: Date.now(),
    paintClearSinceMs: Date.now(),
  }
  // The last non-empty value the control held: a page that clears the control after copying it must not end the checks.
  let lastValue = ''
  // How often each value already appeared in the rendered text when it arrived: page text, not a copy.
  const baselines = new Map<string, number>()
  // Every root the learner could see: the page, the open shadow roots in it and the same-origin frames in it, recursively. A cross-origin frame has no readable document, so its text and controls cannot be checked: while one is drawn, the observer keeps a cross-origin interval and the gate withholds images instead.
  // Realm-independent: a frame's nodes fail the parent realm's `instanceof`, so roots and elements are told apart by `nodeType` and `tagName`.
  const observedRoots = new WeakSet<object>()
  // Set once any canvas of any reachable realm was asked to draw a watched value: pixels already drawn cannot be read back, so the page stays unsafe for the rest of the run.
  let drewValueOnCanvas = false
  // The documents whose realm this observer already registered with, so a realm is visited once per observer. A frame that loads another document has a new realm behind the same window object, so the document is the key.
  const wrappedDocuments = new WeakSet<object>()
  // Set while a full check is owed: a walk of the roots met one no check has read yet (a shadow root attached since, a document a frame loaded), or the armed control holds a value no check has read yet. The next check reads the text as well, because the root may show text, and the page may hold the value, with no mutation this observer was told of. It stays set until a full check has come to its end.
  let fullCheckOwed = false
  // Whether some root held a watched value in text that was not rendered at the last full check. Such text comes on screen with no mutation (a style rule that goes, a pseudo-class, an animation), so while it is there every check before a paint is a full one.
  let unrenderedCopyHeld = false
  // Shared by every observer of a realm: a drawing method is wrapped once, and each observer joins the wrapper's listeners (a second arm or a re-arm wraps nothing again).
  const listenersKey = Symbol.for('codebook.secretFrameCanvasListeners')
  // A canvas drawing method once wrapped: it carries the listeners of every observer of its realm.
  type CanvasTextMethod = ((...args: unknown[]) => unknown) & {
    [key: symbol]: Set<(text: unknown) => void>
  }
  // A value checked for copies is non-empty and at least `copyMinChars` long; a shorter one cannot be told from page text.
  const watchable = (value: string | undefined): string | undefined =>
    value !== undefined && value !== '' && value.length >= copyMinChars
      ? value
      : undefined
  const typedValue = watchable(secretValue)
  // Both the typed value and the last one the control held are checked for the rest of the run, whatever the control holds now.
  const watchedValues = (): string[] =>
    [typedValue, lastValue].filter(
      (value): value is string => value !== undefined && value !== '',
    )
  // Each root has exactly one mutation observer, the page's document included (a second one would run every full check twice).
  const observeRoot = (root: ParentNode): void => {
    if (observedRoots.has(root)) return
    observedRoots.add(root)
    fullCheckOwed = true
    new MutationObserver(() => check()).observe(root, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    })
  }
  // The document an embedding element (iframe, frame, object, embed) shows; null when another origin refuses access, so its content cannot be checked.
  const embeddedDocument = (element: Element): Document | null => {
    try {
      return element.tagName === 'EMBED'
        ? ((element as HTMLEmbedElement).getSVGDocument?.() ?? null)
        : ((element as HTMLIFrameElement).contentDocument ?? null)
    } catch {
      return null
    }
  }
  // The roots one root opens: the open shadow roots of its elements, and the documents its same-origin embedded frames show now.
  const rootsInside = (root: ParentNode): ParentNode[] => {
    const inner: ParentNode[] = []
    // No selector matches a shadow host, so every element is asked. This walk runs before every paint: about 0.25 ms on a page of 2,000 elements, 1.2 ms at 10,000 and 7 ms at 50,000 on the development Mac (Cycle 0154).
    const elements = root.querySelectorAll('*')
    for (let index = 0; index < elements.length; index += 1) {
      const shadowRoot = elements[index]?.shadowRoot
      if (shadowRoot) inner.push(shadowRoot)
    }
    for (const element of Array.from(
      root.querySelectorAll(embeddedDocumentSelector),
    )) {
      const embedded = embeddedDocument(element)
      if (embedded) inner.push(embedded)
    }
    return inner
  }
  // Walks the page as it is now, so a root no longer in it is never read and a new one is met at once, however the page made it (a kept reference to `attachShadow`, a frame's own navigation).
  const visibleRoots = (): ParentNode[] => {
    const roots: ParentNode[] = []
    const visit = (root: ParentNode): void => {
      roots.push(root)
      // A frame document has its own prototypes: wrap them as soon as the frame is reachable.
      if ((root as Node).nodeType === 9) wrapRealmOf(root as Document)
      // Mutations in a shadow root or a frame document are not seen by the observer on the page's document.
      observeRoot(root)
      for (const inner of rootsInside(root)) visit(inner)
    }
    visit(document)
    return roots
  }
  const countIn = (text: string, value: string): number =>
    text.split(value).length - 1
  // Whether a text node has a box: one under `display: none` has none.
  const textHasBox = (text: Text): boolean => {
    const range = text.ownerDocument.createRange()
    range.selectNodeContents(text)
    return range.getClientRects().length > 0
  }
  // The rendered text of one element child of a shadow root, as it joins its neighbours'. A child with no box shows nothing (its own `innerText` would answer its whole text content); `display: contents` gives a child's children their boxes. A child laid out in the line is joined as it is; a block starts and ends a line, and a `br` breaks one.
  const renderedTextOfChild = (child: Element, view: Window): string => {
    const display = view.getComputedStyle(child).display
    // A `br` breaks the line unless a style takes it out of the layout.
    if (child.tagName === 'BR') return display === 'none' ? '' : '\n'
    if (display !== 'contents' && child.getClientRects().length === 0) return ''
    const rendered = (child as HTMLElement).innerText ?? ''
    return display.startsWith('inline') || display === 'contents'
      ? rendered
      : `\n${rendered}\n`
  }
  // Whether a `white-space` value shows runs of white space as they are written.
  const keepsWhiteSpaceRuns = (whiteSpace: string): boolean =>
    ['pre', 'pre-wrap', 'break-spaces'].includes(whiteSpace)
  // A text node's text as its element's `white-space` shows it, which is what `innerText` answers for an element: a run of white space is one space, unless the value keeps runs (`pre`, `pre-wrap`, `break-spaces`); `pre-line` keeps the line breaks.
  const shownText = (data: string, whiteSpace: string): string => {
    if (keepsWhiteSpaceRuns(whiteSpace)) return data
    return data.replace(
      whiteSpace === 'pre-line' ? /[ \t\f]+/g : /[ \t\n\r\f]+/g,
      ' ',
    )
  }
  // One own text of a shadow root as the host shows it, or nothing while it has no box or the host's `visibility` hides it.
  const shownOwnText = (own: Text, hostStyle: CSSStyleDeclaration): string =>
    hostStyle.visibility === 'visible' && textHasBox(own)
      ? shownText(own.data, hostStyle.whiteSpace)
      : ''
  // The rendered text of a shadow root, which has no `innerText` of its own, as the pieces between its cuts. Its children's text is taken in order, so a value split across neighbouring nodes is found as in a document; a text node that is the root's own counts while it has a box and the host's `visibility` does not hide it, with its white space as the host shows it.
  // A cut is a space that begins an own text where the host collapses runs. Whether that space shows depends on how the browser lays out the line before it, which cannot be told from here (measured in Chrome with a document's `innerText`: nothing after `alpha ` in a neighbouring text or element, a space after hidden text, after a kept or non-breaking space and after an element with a box of its own). The text is cut there and read both ways ({@link occurrencesInRoot}).
  const renderedSegmentsOfShadowRoot = (root: ShadowRoot): string[] => {
    const view = root.ownerDocument.defaultView
    if (view === null) return ['']
    const hostStyle = view.getComputedStyle(root.host)
    const hostCollapsesRuns = !keepsWhiteSpaceRuns(hostStyle.whiteSpace)
    const segments = ['']
    for (const child of Array.from(root.childNodes)) {
      if (child.nodeType === 1) {
        segments[segments.length - 1] += renderedTextOfChild(
          child as Element,
          view,
        )
        continue
      }
      if (child.nodeType !== 3) continue
      const shown = shownOwnText(child as Text, hostStyle)
      if (hostCollapsesRuns && shown.startsWith(' '))
        segments.push(shown.slice(1))
      else segments[segments.length - 1] += shown
    }
    return segments
  }
  // A text as its characters that are no spaces, with how many spaces stand before each of them at least and at most (one more entry counts those after the last): a written space stands there for certain, a cut, written as U+0000, may be one more. (Page text that holds U+0000 itself reads as one more cut, which can only find more.)
  const spacingOf = (
    text: string,
  ): { characters: string[]; least: number[]; most: number[] } => {
    const characters: string[] = []
    const least: number[] = []
    const most: number[] = []
    // The spaces met since the last character: written ones stand for certain, each cut may be one more.
    let written = 0
    let possible = 0
    for (const character of text) {
      if (character === ' ') {
        written += 1
        possible += 1
      } else if (character === '\u0000') possible += 1
      else {
        characters.push(character)
        least.push(written)
        most.push(possible)
        written = 0
        possible = 0
      }
    }
    // The spaces after the last character.
    least.push(written)
    most.push(possible)
    return { characters, least, most }
  }
  const countAt = (counts: number[], index: number): number =>
    counts[index] ?? 0
  // Whether a value may be drawn in a text from one of its characters on: the value's characters follow each other, with as many spaces between two of them as the text can have there, and at least as many as the value has at its two ends.
  const isDrawnFrom = (
    page: ReturnType<typeof spacingOf>,
    wanted: ReturnType<typeof spacingOf>,
    start: number,
  ): boolean => {
    const length = wanted.characters.length
    if (
      countAt(wanted.least, 0) > countAt(page.most, start) ||
      countAt(wanted.least, length) > countAt(page.most, start + length)
    )
      return false
    for (let offset = 0; offset < length; offset += 1) {
      if (page.characters[start + offset] !== wanted.characters[offset])
        return false
      // The spaces before the value's first character were asked above.
      if (offset === 0) continue
      const spaces = countAt(wanted.least, offset)
      if (
        spaces < countAt(page.least, start + offset) ||
        spaces > countAt(page.most, start + offset)
      )
        return false
    }
    return true
  }
  // How often a value may be drawn in a shadow root's text whose cuts are written as U+0000, with each cut read on its own as a space or as nothing. One walk over the text and, from each place a match can begin, one over the value: no pattern that could try the cuts in every combination.
  const countAcrossCuts = (text: string, value: string): number => {
    const page = spacingOf(text)
    const wanted = spacingOf(value)
    const length = wanted.characters.length
    // A value of spaces only has no character to look for.
    if (length === 0) return 0
    let count = 0
    for (let start = 0; start + length <= page.characters.length; start += 1) {
      if (!isDrawnFrom(page, wanted, start)) continue
      count += 1
      // The next match begins after this one, as in a count of a plain text.
      start += length - 1
    }
    return count
  }
  // How often a root draws a value. A document's `innerText` is its rendered text (script, style and hidden elements are left out). A shadow root's text is read both ways at each of its cuts: `least` counts what is drawn however the browser laid out each line, `most` what is drawn in some reading (every cut a space, every cut nothing, or each cut on its own).
  const occurrencesInRoot = (
    root: ParentNode,
    value: string,
  ): { least: number; most: number } => {
    if ((root as Node).nodeType === 9) {
      const drawn = countIn((root as Document).body?.innerText ?? '', value)
      return { least: drawn, most: drawn }
    }
    const segments = renderedSegmentsOfShadowRoot(root as ShadowRoot)
    const least = segments.reduce(
      (total, segment) => total + countIn(segment, value),
      0,
    )
    // Text without a cut has one reading.
    if (segments.length === 1) return { least, most: least }
    return {
      least,
      most: Math.max(
        countIn(segments.join(' '), value),
        countIn(segments.join(''), value),
        countAcrossCuts(segments.join('\u0000'), value),
      ),
    }
  }
  // The text a root holds, rendered or not: a document's body, or everything inside a shadow root.
  const heldTextOf = (root: ParentNode): string =>
    ((root as Node).nodeType === 9
      ? (root as Document).body?.textContent
      : (root as Node).textContent) ?? ''
  // Attributes are drawn by CSS `attr()` generated content and by `title` tooltips. Left out: hidden inputs (never drawn), the armed control's own `value` attribute, the `value` attribute of any password input (React syncs a controlled input's attribute, and a password input never draws it) and the `value` attribute of an input that is not drawn on screen (the hidden twin of a show-password toggle; once it is drawn, the check of the controls reads what it shows).
  const isHiddenInput = (element: Element): boolean =>
    element.tagName === 'INPUT' &&
    (element as HTMLInputElement).type === 'hidden'
  const isUndrawnValueAttribute = (
    element: Element,
    attributeName: string,
  ): boolean =>
    attributeName === 'value' &&
    element.tagName === 'INPUT' &&
    (element === node ||
      (element as HTMLInputElement).type === 'password' ||
      !isDrawn(element))
  const attributeOccurrencesInElement = (
    element: Element,
    value: string,
  ): number => {
    if (isHiddenInput(element)) return 0
    let total = 0
    for (const attribute of Array.from(element.attributes)) {
      // Only an attribute that holds the value is asked whether it is drawn.
      const held = countIn(attribute.value, value)
      if (held > 0 && !isUndrawnValueAttribute(element, attribute.name))
        total += held
    }
    return total
  }
  const attributeOccurrencesInRoot = (
    root: ParentNode,
    value: string,
  ): number =>
    Array.from(root.querySelectorAll('*')).reduce(
      (total, element) => total + attributeOccurrencesInElement(element, value),
      0,
    )
  // One read of every root for one value: how often it is drawn (rendered text and attributes) at least and at most ({@link occurrencesInRoot}), and whether a root holds it in text that is not rendered now.
  const readTextFor = (
    value: string,
  ): { least: number; most: number; heldUnrendered: boolean } => {
    let least = 0
    let most = 0
    let heldUnrendered = false
    for (const root of visibleRoots()) {
      const rendered = occurrencesInRoot(root, value)
      const held = heldTextOf(root)
      // Text off the screen is matched as it is written and as it would show with its runs of white space collapsed: which of the two a later style gives it is not known yet.
      if (
        Math.max(
          countIn(held, value),
          countIn(shownText(held, 'normal'), value),
        ) > rendered.least
      )
        heldUnrendered = true
      const inAttributes = attributeOccurrencesInRoot(root, value)
      least += rendered.least + inAttributes
      most += rendered.most + inAttributes
    }
    return { least, most, heldUnrendered }
  }
  // The value the learner will type is counted before anything is typed; in a replacing document the value was never page text, so any occurrence is a copy.
  const recordTypedBaseline = (): void => {
    if (typedValue === undefined) return
    if (selector === null) {
      baselines.set(typedValue, 0)
      return
    }
    const read = readTextFor(typedValue)
    // Only what the page certainly draws is page text; what it may draw counts as a copy at the next full check.
    baselines.set(typedValue, read.least)
    unrenderedCopyHeld = read.heldUnrendered
  }
  // A control other than the armed one shows the value when it holds it whole (a longer value that contains a long secret counts, a short one must match exactly).
  const holdsValue = (held: string, value: string): boolean =>
    value.length >= copyMinChars ? held.includes(value) : held === value
  // A canvas call is the only moment its text is known: a call whose text holds a watched value marks the page unsafe for good.
  const noteCanvasText = (text: unknown): void => {
    // The control may hold a value the observer has not read yet.
    armedControlReason()
    const drawn = String(text)
    if (watchedValues().some((value) => holdsValue(drawn, value))) {
      drewValueOnCanvas = true
      check(false)
    }
  }
  const wrapCanvasMethod = (
    prototype: Record<string, unknown>,
    method: string,
  ): void => {
    const original = prototype[method] as CanvasTextMethod | undefined
    if (typeof original !== 'function') return
    // Already wrapped by an earlier arm: only join its listeners.
    const existing = original[listenersKey]
    if (existing !== undefined) {
      existing.add(noteCanvasText)
      return
    }
    const listeners = new Set([noteCanvasText])
    const wrapper = function (this: unknown, ...args: unknown[]) {
      for (const listener of listeners) listener(args[0])
      return Reflect.apply(original, this, args)
    } as CanvasTextMethod
    wrapper[listenersKey] = listeners
    prototype[method] = wrapper
  }
  // A realm's prototype of one canvas context type, or `undefined` when the realm has no such type.
  const canvasPrototype = (
    realm: Window,
    constructorName: string,
  ): Record<string, unknown> | undefined =>
    (
      realm as unknown as Record<
        string,
        { prototype: Record<string, unknown> } | undefined
      >
    )[constructorName]?.prototype
  const wrapCanvasContext = (
    prototype: Record<string, unknown> | undefined,
  ): void => {
    if (prototype === undefined) return
    for (const method of ['fillText', 'strokeText'])
      wrapCanvasMethod(prototype, method)
  }
  const wrapCanvasPrototypes = (realm: Window): void => {
    try {
      for (const constructorName of [
        'CanvasRenderingContext2D',
        'OffscreenCanvasRenderingContext2D',
      ])
        wrapCanvasContext(canvasPrototype(realm, constructorName))
    } catch {
      // A realm that refuses the wrap (frozen prototype) is a stated limit of this gate.
    }
  }
  const wrapRealmOf = (shown: Document): void => {
    const realm = shown.defaultView
    if (realm === null || wrappedDocuments.has(shown)) return
    wrappedDocuments.add(shown)
    wrapCanvasPrototypes(realm)
  }
  // A plain control draws its value as text: a textarea, or an input that is neither a password nor hidden.
  const drawsValue = (element: Element): boolean =>
    element.tagName === 'TEXTAREA' ||
    (element.tagName === 'INPUT' &&
      !['password', 'hidden'].includes((element as HTMLInputElement).type))
  // Whether a plain control of these roots other than the armed one holds one of the values and is drawn on screen; each root's controls are read once. A control the page keeps off the screen (the hidden twin of a show-password toggle) shows nothing; it is read again before every paint.
  const plainControlHoldsAny = (
    values: string[],
    roots: ParentNode[],
  ): boolean =>
    values.length > 0 &&
    roots.some((root) =>
      Array.from(root.querySelectorAll('input, textarea')).some(
        (element) =>
          element !== node &&
          drawsValue(element) &&
          values.some((value) =>
            holdsValue((element as HTMLInputElement).value, value),
          ) &&
          isDrawn(element),
      ),
    )
  const rememberValue = (control: HTMLInputElement): void => {
    if (control.value === '' || control.value === lastValue) return
    lastValue = control.value
    // The value has no baseline yet, and the page may already hold it in text that is off the screen: the check that first reads it reads the text as well.
    fullCheckOwed = true
  }
  // The armed element itself, whatever the selector matches now: the selector only serves to notice a replacement.
  const armedControlReason = (): SecretFrameFailureReason | undefined => {
    if (node === undefined || !node.isConnected) return undefined
    // A show-password toggle changes the type; the selector may stop matching by then.
    if (node.type !== 'password') return 'control-not-password'
    rememberValue(node)
    return undefined
  }
  // A full check's read of the text: every watched value is read once. It tells whether one is drawn more often than when it arrived, and keeps whether one is held in text that is not rendered.
  const textCopyReason = (
    watched: string[],
  ): SecretFrameFailureReason | undefined => {
    let copied = false
    let heldUnrendered = false
    // The typed value and the control's last value are mostly the same one.
    for (const value of new Set(watched)) {
      if (value.length < copyMinChars) continue
      const read = readTextFor(value)
      if (read.heldUnrendered) heldUnrendered = true
      // A value read for the first time: what the page certainly draws of it now is page text, not a copy. Where a space may or may not show, the reading that draws the value more often decides.
      if (!baselines.has(value)) baselines.set(value, read.least)
      if (read.most > (baselines.get(value) ?? 0)) copied = true
    }
    unrenderedCopyHeld = heldUnrendered
    return copied ? 'value-copied-to-text' : undefined
  }
  // What the check before each paint reads: the armed control, a value once drawn on a canvas, and the plain controls of every root the page has now. Only a full check reads rendered text and attributes as well ({@link textCopyReason}).
  const paintReason = (): SecretFrameFailureReason | undefined => {
    const own = armedControlReason()
    if (own !== undefined) return own
    if (drewValueOnCanvas) return 'value-copied-to-text'
    return plainControlHoldsAny(watchedValues(), visibleRoots())
      ? 'control-replaced'
      : undefined
  }
  // An unsafe time starts when what is unsafe now was last seen safe; one already open only reaches further back. The first reason the page became unsafe is kept.
  const openUnsafe = (
    reason: SecretFrameFailureReason,
    lastSeenSafeMs: number,
  ): void => {
    state.open =
      state.open === null
        ? lastSeenSafeMs
        : Math.min(state.open, lastSeenSafeMs)
    state.reason ??= reason
  }
  const closeUnsafe = (now: number): void => {
    if (state.open === null) return
    state.unsafe.push([state.open, now])
    state.open = null
  }
  // Whether a box is non-empty and overlaps its own window's viewport.
  const boxInViewport = (box: DOMRect, view: Window): boolean =>
    box.width > 0 &&
    box.height > 0 &&
    box.right > 0 &&
    box.bottom > 0 &&
    box.left < view.innerWidth &&
    box.top < view.innerHeight
  // Whether an element is drawn on screen: a non-empty box, not hidden by display/visibility/opacity/content-visibility, inside its own window's viewport, and inside a drawn host frame.
  const isDrawn = (element: Element): boolean => {
    const view = element.ownerDocument.defaultView
    if (view === null) return false
    if (!boxInViewport(element.getBoundingClientRect(), view)) return false
    const visible = element.checkVisibility?.({
      checkOpacity: true,
      checkVisibilityCSS: true,
      opacityProperty: true,
      visibilityProperty: true,
      contentVisibilityAuto: true,
    })
    if (visible === false) return false
    return view.frameElement === null || isDrawn(view.frameElement)
  }
  // The embedding elements seen by the last full check; a per-paint check also reads the page's own document.
  let knownEmbeds: Element[] = []
  // Whether any embedding element whose document cannot be read is drawn now.
  const unreadableEmbedDrawn = (full: boolean): boolean => {
    if (full)
      knownEmbeds = visibleRoots().flatMap((root) =>
        Array.from(root.querySelectorAll(embeddedDocumentSelector)),
      )
    const candidates = full
      ? knownEmbeds
      : [
          ...knownEmbeds,
          ...Array.from(document.querySelectorAll(embeddedDocumentSelector)),
        ]
    return candidates.some(
      (element) =>
        element.isConnected &&
        embeddedDocument(element) === null &&
        isDrawn(element),
    )
  }
  // The times a frame from another origin was drawn. An interval opens at the last full check that saw none (a frame can navigate to another origin with no mutation in this page) and closes only on a full check.
  const crossOrigin: {
    open: number | null
    closed: [number, number][]
    clearSinceMs: number
  } = { open: null, closed: [], clearSinceMs: Date.now() }
  // Ends the open interval at `now`. Past the cap the two oldest closed intervals become one that spans both: the record stays bounded and loses no drawn time (the gap between them is withheld too).
  const closeCrossOrigin = (now: number): void => {
    if (crossOrigin.open === null) return
    crossOrigin.closed.push([crossOrigin.open, now])
    crossOrigin.open = null
    if (crossOrigin.closed.length <= intervalsMax) return
    const oldest = crossOrigin.closed.splice(0, 2)
    crossOrigin.closed.unshift([
      Math.min(...oldest.map(([from]) => from)),
      Math.max(...oldest.map(([, to]) => to)),
    ])
  }
  const checkCrossOrigin = (full: boolean): void => {
    const now = Date.now()
    if (unreadableEmbedDrawn(full))
      crossOrigin.open ??= crossOrigin.clearSinceMs
    // Only a full check reads every root, so only it ends an interval or moves the time a new one is dated to: a per-paint check that saw none may have skipped the root that holds the frame (a frame's own navigation, a shadow root attached since).
    else if (full) {
      closeCrossOrigin(now)
      crossOrigin.clearSinceMs = now
    }
  }
  // Notes what the check before each paint read. It was last seen safe at the last check of either kind, so its unsafe time starts there: a paint that showed it since is inside, also when a page callback ran after this observer's or the page was too busy to run the next check within the margin.
  const notePaintReading = (
    reason: SecretFrameFailureReason | undefined,
    now: number,
  ): void => {
    if (reason !== undefined) openUnsafe(reason, state.paintClearSinceMs)
    else state.paintClearSinceMs = now
  }
  // Takes the rendered text as well, and reads every root and every value the page has now, so it alone can end an unsafe time. `seenBeforePaints` is what the check before each paint read just before it.
  const readWholePage = (
    seenBeforePaints: SecretFrameFailureReason | undefined,
  ): void => {
    const seenByFullCheckOnly = textCopyReason(watchedValues())
    const now = Date.now()
    notePaintReading(seenBeforePaints, now)
    // What only a full check reads may have been drawn at any time since the last full check that saw the page safe, with no mutation this observer was told of: the unsafe time reaches back to that check, as a cross-origin interval's does, also when another reason opened it later or is found beside it.
    if (seenByFullCheckOnly !== undefined)
      openUnsafe(seenByFullCheckOnly, state.clearSinceMs)
    else if (seenBeforePaints === undefined) {
      closeUnsafe(now)
      state.clearSinceMs = now
    }
    checkCrossOrigin(true)
    fullCheckOwed = false
  }
  // Reads the page and records what it shows. A read that skips the rendered text can open an unsafe time but never ends one.
  const readPage = (): void => {
    // The armed control is read first: it may hold a value no check has read yet. The walk of the roots tells whether one is new.
    const seenBeforePaints = paintReason()
    if (fullCheckOwed || unrenderedCopyHeld) {
      readWholePage(seenBeforePaints)
      return
    }
    notePaintReading(seenBeforePaints, Date.now())
    checkCrossOrigin(false)
  }
  // One check of the page. `requestedFull` asks for a full read; a check before a paint is a full one only while one is owed or text holds a watched value off the screen.
  // An error of the page that ends a read early leaves that moment unread. Nothing then vouches for the time since the last full check that saw the page safe, so that time is unsafe, as when a verification gets no answer.
  const check = (requestedFull = true): void => {
    if (requestedFull) fullCheckOwed = true
    // A read that fails in its last part has already moved the time of the last safe full check: what counts is the last one that came to its end.
    const lastCompletedClearMs = state.clearSinceMs
    try {
      readPage()
    } catch (error) {
      openUnsafe('observer-unanswered', lastCompletedClearMs)
      throw error
    }
  }
  // A value set by script raises no mutation: the controls of every root are read before every paint as well. The next paint's check is asked for first, so the checks go on after one that an error of the page ended.
  const watchPaints = (): void => {
    requestAnimationFrame(watchPaints)
    check(false)
  }
  recordTypedBaseline()
  wrapRealmOf(document)
  // Without a value known beforehand, the baseline is taken when the value first arrives with an input event.
  node?.addEventListener('input', () => check())
  // A mutation callback runs before the next paint, so any painted unsafe state is recorded.
  observeRoot(document)
  checkCrossOrigin(true)
  // The typed value's text was read for its baseline, and the first check reads the armed control's own value: no full check is owed yet.
  fullCheckOwed = false
  requestAnimationFrame(watchPaints)
  // A replacing document may already show the value: the unsafe time then starts now, not at the first query.
  if (selector === null) check()
  Object.defineProperty(window, globalName, {
    configurable: true,
    value: {
      query: (): ObserverReport => {
        check()
        return {
          now: Date.now(),
          open: state.open,
          unsafe: state.unsafe.slice(-intervalsMax),
          crossOriginOpen: crossOrigin.open,
          crossOrigin: crossOrigin.closed.slice(),
          ...(state.reason !== undefined && { reason: state.reason }),
        }
      },
    },
  })
  return { ok: true, origin: performance.timeOrigin }
}
/* c8 ignore stop */

/**
 * The page expression that installs one {@link installSecretFrameObserver} with the gate's constants.
 * Built by {@link SecretFrameGate.arm} for an armed control and by the gate when it follows a document replacement (`selector` `null`).
 * @param selector - The armed control's selector, or `null` in a replacing document.
 * @param globalName - The page global the observer keeps its record under.
 * @param secretValue - The typed value, when known; it stays inside the page observer.
 * @returns The expression to evaluate in the page; its value is the observer's install result.
 * @example
 * observerInstallExpression('#pw', '__codebookSecretFrameGate1', undefined) // => '(function installSecretFrameObserver(…) {…})("#pw","__codebookSecretFrameGate1",4,undefined,"iframe, …",100)'
 */
function observerInstallExpression(
  selector: string | null,
  globalName: string,
  secretValue: string | undefined,
): string {
  return `(${installSecretFrameObserver.toString()})(${JSON.stringify(selector)},${JSON.stringify(globalName)},${SECRET_FRAME_VALUE_COPY_MIN_CHARS},${JSON.stringify(secretValue)},${JSON.stringify(SECRET_FRAME_EMBEDDED_DOCUMENT_SELECTOR)},${SECRET_FRAME_OBSERVER_INTERVALS_MAX},${isKeptHidden.toString()})`
}

/** Waits until a moment of the host's clock; one that has passed is not waited for. Called by {@link SecretFrameGate} for a picture. @example await sleepUntil(Date.now() + 50) */
async function sleepUntil(momentMs: number): Promise<void> {
  const restMs = momentMs - Date.now()
  if (restMs > 0) await new Promise((resolve) => setTimeout(resolve, restMs))
}

/**
 * Lets an image of the run's page through only when a password control was safe to draw when the image was captured (ENG-5).
 *
 * Why it exists: Codebook relies on the browser drawing password dots. When a script or a show-password toggle makes the browser draw the text, no frame of that time may be stored or shown as evidence. The claim is honest: the gate does not read pixels; it drops images from windows it cannot call safe and fails the run when the control stopped being a password control.
 * Until {@link SecretFrameGate.arm} is called the gate is inert and every image passes. Created per run; consulted by the screencast delivery of the viewport, by {@link ConfiguredBrowserRun} before a stop screenshot is kept, and by the extension run's pause screenshot. Lane D arms it right before a secret operation is sent.
 * @example
 * const gate = new SecretFrameGate({ evaluate })
 * await gate.arm('input[type=password]')
 * if ((await gate.admitFrame(frame.metadata.timestamp * 1000)) === 'pass') recorder.frame(frame)
 */
export class SecretFrameGate {
  /** Every control armed in the current document, each with the page global its observer keeps its record under; all are consulted for each image. */
  private observers: {
    /** `null` for an observer installed in a document that replaced the one the learner typed in. */
    selector: string | null
    global: string
    /** Held only here and inside the page observer; never logged, journaled or put in a failure. */
    secretValue: string | undefined
  }[] = []
  private observersInstalled = 0
  private failureReason?: SecretFrameFailureReason
  /** When the first unsafe time began (page clock); every image at or after it is dropped. */
  private firstUnsafeMs?: number
  private intervals: [number, number][] = []
  private lastAnswerMs = 0
  /** When a secret too short to tell from ordinary page text was sent (host clock); no image from then on can be verified, so every one is dropped. */
  private unverifiableSinceMs?: number
  /** When the observer was last installed (host clock), where an observer that never answered started to vouch for the page. */
  private armedAtMs = 0
  /** Times between the last verified-safe answer of an observer and the release that followed its document's replacement; no image from them is verified. */
  private unverifiedGaps: [number, number][] = []
  private openSinceMs: number | null = null
  private failureReported = false
  /** The `performance.timeOrigin` of the document the observer was installed in; another value means the page loaded a new document. */
  private documentOrigin?: number
  /** How many document replacements were followed without an answer from a new observer between them. */
  private replacementsInRow = 0
  /** The verification waiting for its send time; every image captured before it is sent joins it and is answered by its report. */
  private pendingVerification?: Promise<void>
  /** The verification whose request is on the wire, so no second one is sent meanwhile. */
  private verificationInFlight?: Promise<void>
  /** When the last verification request was sent (host clock). */
  private lastVerificationSentMs = 0
  private counts = {
    verifications: 0,
    failures: 0,
    passes: 0,
    drops: 0,
    crossOriginDrops: 0,
  }
  /** The times a drawn frame from another origin was on screen in the current document, reported by its observers (page clock). Never a failure. Each report covers every interval its observer closed (the oldest merged past the cap), so the latest replaces the one before. */
  private crossOriginIntervals: [number, number][] = []
  /** When a drawn frame from another origin appeared and has not left (page clock), or `null`. */
  private crossOriginOpenSinceMs: number | null = null
  /** Cross-origin intervals of replaced documents, so a late image of an old document is still withheld. */
  private retiredCrossOriginIntervals: [number, number][] = []
  /** The images withheld so far; `errorPage` and `anotherSite` stand here only once one was, so a run without either reports what it always did. */
  private withheldTotals: {
    crossOriginFrame: number
    secretNotVerified: number
    errorPage?: number
    anotherSite?: number
  } = { crossOriginFrame: 0, secretNotVerified: 0 }
  /** The times an error page of the application may have been on screen. */
  private readonly errorPage = new WithheldTimes({
    beforeMs: ERROR_PAGE_NOTICE_MARGIN_MS,
    afterMs: 0,
  })
  /** The times the page may have shown another site: from the request on, until a page of the application stood for a moment. */
  private readonly otherSite = new WithheldTimes({
    beforeMs: OTHER_SITE_MARGIN_MS,
    afterMs: OTHER_SITE_MARGIN_MS,
  })
  /** Whether no request tells that the page goes to another site ({@link awaitNewsOfSites}). */
  private isSiteUnannounced = false
  /** Whether the page's main frame waits for its next document now ({@link awaitDocument}). */
  private isDocumentAwaited = false
  /** When the last such wait ended (host clock): a question sent before then was held by it. */
  private documentWaitEndedMs = -Infinity
  private summarySinceMs = Date.now()

  constructor(private readonly options: SecretFrameGateOptions) {}

  /** Whether a secret operation was announced, so images are checked. */
  get armed(): boolean {
    return this.observers.length > 0
  }

  /**
   * How many images the gate withheld in this run, by reason.
   * Read by {@link ConfiguredBrowserRun} for the run resource.
   * @example gate.withheld // => { crossOriginFrame: 1, secretNotVerified: 0 }
   */
  get withheld(): Readonly<{
    crossOriginFrame: number
    secretNotVerified: number
    errorPage?: number
    anotherSite?: number
  }> {
    return this.withheldTotals
  }

  /**
   * Withholds every image from now on, because the application answered with an error page, until {@link releaseErrorPage}.
   * Called by {@link ErrorPages} for an HTML answer of the application that can be its exception page, armed gate or not. A second error answer meanwhile changes nothing.
   * @example gate.withholdErrorPage() // the next image is 'drop-error-page'
   */
  withholdErrorPage(): void {
    this.errorPage.begin()
  }

  /**
   * Lets images through again once the next document replaced the error page; an image from before that still asks in vain.
   * Called by {@link ErrorPages} for the next document the page's main frame commits. Chrome draws nothing of the old page after the commit, also while the new one has not drawn yet (measured on Chrome 159).
   * @example gate.releaseErrorPage() // an image captured from now on passes
   */
  releaseErrorPage(): void {
    this.errorPage.end()
  }

  /**
   * Keeps every image a moment back from now on, because Chrome tells nothing of the page's requests: the news of another site then comes with its document alone, which its first picture can precede.
   * Called by {@link ConfiguredBrowserRun} when the page refuses `Network.enable`.
   * @example gate.awaitNewsOfSites() // each verdict comes {@link OTHER_SITE_MARGIN_MS} after its image
   */
  awaitNewsOfSites(): void {
    this.isSiteUnannounced = true
  }

  /**
   * Withholds every image from now on and asks the page nothing, because its main frame shows another site or asked for one, until {@link releaseOtherSite}.
   * Called by {@link AwaitedDocument}, armed gate or not; again and again without a change.
   * @example gate.withholdOtherSite() // the next image is 'drop-another-site'
   */
  withholdOtherSite(): void {
    this.otherSite.begin()
  }

  /**
   * Lets images through again once a page of the application stands; what the learner typed is watched again in that document, as after every load.
   * Called by {@link AwaitedDocument}.
   * @example gate.releaseOtherSite() // an image captured more than {@link OTHER_SITE_MARGIN_MS} later passes
   */
  releaseOtherSite(): void {
    if (!this.otherSite.isOpen) return
    this.otherSite.end()
    // Asked for at once, and not with the next picture: a page that stands still is drawn once more alone ({@link BrowserViewport.drawAgain}), and the picture that finds a new document is withheld.
    if (this.armed) void this.requestVerification()
  }

  /**
   * Notes that the page's main frame asked for its next document, as a form without a script or a link does. Until that document commits Chrome holds every question to the page (measured on Chrome 159), so an image of that time is withheld at once, and an unanswered question does not fail the gate.
   * Called by {@link AwaitedDocument} for a document request of the main frame, armed gate or not.
   * @example gate.awaitDocument() // the next image of an armed gate is 'drop'; `failure` stays undefined
   */
  awaitDocument(): void {
    this.isDocumentAwaited = true
  }

  /**
   * Notes that the wait for the next document is over, because it committed or because its request ended without one; the next image asks the page again.
   * Called by {@link AwaitedDocument}.
   * @example gate.endDocumentWait()
   */
  endDocumentWait(): void {
    if (!this.isDocumentAwaited) return
    this.isDocumentAwaited = false
    this.documentWaitEndedMs = Date.now()
  }

  /** Why capture stopped for the rest of the run, once it did. */
  get failure(): SecretFrameFailureReason | undefined {
    return this.failureReason
  }

  /**
   * Starts watching a password control; from now on every image is checked.
   * Called right before a secret input is sent. A control already armed with the same selector and value stays armed; another control is watched as well, so a password and a confirmation field are both consulted for every image.
   * @param selector - The selector of the control that receives the secret.
   * @param secretValue - The value that will be typed, when known: the observer counts its occurrences in the page's text before it is sent, so a copy made by a page handler that runs before the observer is still a copy. Never logged.
   * @returns Resolves when the observer is installed; if the control is not a password control, or the page cannot answer, the gate fails (the run then fails with `SECRET_BECAME_VISIBLE`) and no image passes.
   * @example
   * await gate.arm('#password', 'correct horse')
   */
  async arm(selector: string, secretValue?: string): Promise<void> {
    if (
      this.observers.some(
        (observer) =>
          observer.selector === selector &&
          observer.secretValue === secretValue,
      )
    )
      return
    // A value shorter than the copy minimum cannot be told from page text: its copies are never checked, so no later image is claimed safe.
    if (
      secretValue !== undefined &&
      secretValue !== '' &&
      secretValue.length < SECRET_FRAME_VALUE_COPY_MIN_CHARS
    )
      this.unverifiableSinceMs ??= Date.now()
    // Each observer keeps its own record: a later arm never overwrites an earlier control's.
    this.observersInstalled += 1
    const entry = {
      selector,
      global: `${SECRET_FRAME_OBSERVER_GLOBAL}${this.observersInstalled}`,
      secretValue,
    }
    if (this.observers.length === 0) this.armedAtMs = Date.now()
    this.observers.push(entry)
    try {
      const result = await this.install(entry)
      const parsed = result as {
        ok?: boolean
        origin?: number
        reason?: SecretFrameFailureReason
      }
      if (parsed?.ok !== true)
        this.fail(parsed?.reason ?? 'observer-unanswered', -Infinity)
      else {
        // Observers of an earlier document are gone with it; what they last vouched for ends there.
        if (
          this.documentOrigin !== undefined &&
          this.documentOrigin !== parsed.origin
        )
          this.retireObserversExcept(entry)
        this.documentOrigin = parsed.origin
      }
    } catch {
      this.fail('observer-unanswered', -Infinity)
    }
  }

  /**
   * Decides whether a screencast frame may be stored.
   * @param capturedAtMs - The frame's capture time on the page clock (ms since the epoch).
   * @returns `pass` when a verification answered after the capture shows the control was safe then and no frame from another origin was drawn; `drop` or `drop-cross-origin-frame` otherwise (the interval is an unrecorded gap).
   * @example
   * await gate.admitFrame(Date.now()) // => 'pass' for an unarmed gate
   */
  admitFrame(capturedAtMs: number): Promise<SecretFrameVerdict> {
    return this.admitImage(capturedAtMs, capturedAtMs, 'frame')
  }

  /**
   * Decides whether a screenshot taken between two times may be stored.
   * @param startedAtMs - When the screenshot request was sent (page clock, ms since the epoch).
   * @param finishedAtMs - When its answer arrived.
   * @returns `pass` when the control was safe throughout the window and no frame from another origin was drawn; `drop` or `drop-cross-origin-frame` otherwise.
   * @example
   * await gate.admitCapture(startedAt, Date.now())
   */
  admitCapture(
    startedAtMs: number,
    finishedAtMs: number,
  ): Promise<SecretFrameVerdict> {
    return this.admitImage(startedAtMs, finishedAtMs, 'capture')
  }

  /** Decides over an image: another site and an error page of the application are withheld first, then the observers are asked. */
  private async admitImage(
    fromMs: number,
    toMs: number,
    kind: 'frame' | 'capture',
  ): Promise<SecretFrameVerdict> {
    // Chrome restores a page of another site without a request, and its first picture can come before the news of it: a run that was there once keeps a picture only a moment later, and so does one in which Chrome tells no requests at all.
    if (this.otherSite.hasBeen || this.isSiteUnannounced)
      await sleepUntil(toMs + OTHER_SITE_MARGIN_MS)
    // Both are withheld whatever the observers say: an error page can print cookies nobody typed, and another site is asked nothing.
    const reason = this.unwatchedReasonOf(fromMs, toMs)
    if (reason) return this.withhold(kind, toMs, reason)
    const verdict = await this.admit(fromMs, toMs, kind)
    if (verdict !== 'pass') return verdict
    // Either can have begun while the observers were asked.
    const lateReason = this.unwatchedReasonOf(fromMs, toMs)
    return lateReason ? this.withhold(kind, toMs, lateReason) : verdict
  }

  /** Tells why an image is withheld without a question to the page, or nothing for one that the observers judge. Called by {@link admitImage}. */
  private unwatchedReasonOf(
    fromMs: number,
    toMs: number,
  ): SecretFrameWithholdReason | undefined {
    if (this.otherSite.covers(fromMs, toMs)) return 'another-site'
    return this.errorPage.covers(fromMs, toMs) ? 'error-page' : undefined
  }

  /** Decides over an image by what the armed observers and the replaced documents say. Called by {@link admitImage}. */
  private async admit(
    fromMs: number,
    toMs: number,
    kind: 'frame' | 'capture',
  ): Promise<SecretFrameVerdict> {
    // Fail-closed default for any caller that arms with a value shorter than the copy minimum: Codebook cannot verify any later image, so it is an unrecorded gap; the run itself goes on. The run's own callers never reach this: the ask-learner box and a prepared password both refuse such a value before it is typed.
    if (
      this.unverifiableSinceMs !== undefined &&
      toMs >= this.unverifiableSinceMs
    ) {
      return this.withhold(kind, toMs, 'secret-not-verified')
    }
    // Unarmed: nothing secret was sent, every image passes as before, except those of a gap left by a document replacement.
    if (!this.armed) return this.admitUnarmed(fromMs, toMs, kind)
    // A verification must answer after the capture; one answered earlier is not reused. One that was already on the wire when the image arrived answers an earlier time, so the image asks for the next one.
    if (this.lastAnswerMs < toMs + SECRET_FRAME_MARGIN_MS) {
      await this.requestVerification()
      if (this.lastAnswerMs < toMs && this.failureReason === undefined)
        await this.requestVerification()
    }
    // The page loaded a new document while the answer was awaited: the secret control is gone and the image shows the new page, unless it was captured in the gap before the replacement was noticed.
    if (!this.armed) return this.admitUnarmed(fromMs, toMs, kind)
    const safe =
      this.lastAnswerMs >= toMs &&
      !this.inUnverifiedGap(fromMs, toMs) &&
      !this.overlapsUnsafe(
        fromMs - SECRET_FRAME_MARGIN_MS,
        toMs + SECRET_FRAME_MARGIN_MS,
      )
    if (!safe) return this.withhold(kind, toMs, 'secret-not-verified')
    // The observers cannot read a frame from another origin: an image in which one was drawn is withheld, and the run goes on.
    if (this.overlapsCrossOrigin(fromMs, toMs))
      return this.withhold(kind, toMs, 'cross-origin-frame')
    this.count('passes')
    return 'pass'
  }

  /** Records one withheld image (journal count, totals, recorder gap) and returns its verdict. */
  private withhold(
    kind: 'frame' | 'capture',
    atMs: number,
    reason: SecretFrameWithholdReason,
  ): Exclude<SecretFrameVerdict, 'pass'> {
    this.options.onDrop?.({ kind, atMs, reason })
    if (reason === 'cross-origin-frame') {
      this.counts.crossOriginDrops += 1
      this.withheldTotals.crossOriginFrame += 1
    } else if (reason === 'error-page')
      this.withheldTotals.errorPage = (this.withheldTotals.errorPage ?? 0) + 1
    else if (reason === 'another-site')
      this.withheldTotals.anotherSite =
        (this.withheldTotals.anotherSite ?? 0) + 1
    else this.withheldTotals.secretNotVerified += 1
    // Counted last: counting may hand the interval's summary over, and every count of this drop belongs to that summary.
    this.count('drops')
    return VERDICT_OF_WITHHOLD_REASON[reason]
  }

  /** Whether `[fromMs, toMs]` (widened by the margin) touches a time a frame from another origin was drawn, in this document or a replaced one. */
  private overlapsCrossOrigin(fromMs: number, toMs: number): boolean {
    const from = fromMs - SECRET_FRAME_MARGIN_MS
    const to = toMs + SECRET_FRAME_MARGIN_MS
    if (
      this.crossOriginOpenSinceMs !== null &&
      to >= this.crossOriginOpenSinceMs
    )
      return true
    return [
      ...this.crossOriginIntervals,
      ...this.retiredCrossOriginIntervals,
    ].some(([start, end]) => from <= end && to >= start)
  }

  /** Adds to a count and journals the interval's summary once it is long enough. */
  private count(name: keyof SecretFrameGate['counts']): void {
    this.counts[name] += 1
    if (Date.now() - this.summarySinceMs >= SECRET_FRAME_SUMMARY_INTERVAL_MS)
      this.flushSummary()
  }

  /**
   * Hands the counts of the interval so far to {@link SecretFrameGateOptions.onSummary}, when anything was counted.
   * Called by the gate itself on an interval and by the run when it ends, so a short run still journals its counts.
   * @example gate.flushSummary()
   */
  flushSummary(): void {
    const { verifications, failures, passes, drops, crossOriginDrops } =
      this.counts
    if (verifications + failures + passes + drops === 0) return
    const untilMs = Date.now()
    this.options.onSummary?.({
      sinceMs: this.summarySinceMs,
      untilMs,
      verifications,
      failures,
      passes,
      drops,
      crossOriginDrops,
    })
    this.summarySinceMs = untilMs
    this.counts = {
      verifications: 0,
      failures: 0,
      passes: 0,
      drops: 0,
      crossOriginDrops: 0,
    }
  }

  /**
   * Returns a verification that is sent after this call: at most one is on the wire, two requests are at least {@link SECRET_FRAME_MIN_VERIFICATION_INTERVAL_MS} apart, and every image asking before the send shares it.
   * Nothing is sent unless an image asked, so a page with no new image costs no request, and nothing while the page waits for its next document.
   */
  private requestVerification(): Promise<void> {
    // The image stays without an answer and is withheld at once, so the images behind it do not queue up for the whole wait.
    if (this.isDocumentAwaited) return Promise.resolve()
    this.pendingVerification ??= this.sendVerification()
    return this.pendingVerification
  }

  private async sendVerification(): Promise<void> {
    // The caller stores this promise before the send time is reached.
    await Promise.resolve()
    await this.verificationInFlight
    const waitMs =
      this.lastVerificationSentMs +
      SECRET_FRAME_MIN_VERIFICATION_INTERVAL_MS -
      Date.now()
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs))
    // From here on an image asking needs a verification sent after it.
    this.pendingVerification = undefined
    this.lastVerificationSentMs = Date.now()
    this.counts.verifications += 1
    const flight = this.refresh()
    this.verificationInFlight = flight
    try {
      await flight
    } finally {
      if (this.verificationInFlight === flight)
        this.verificationInFlight = undefined
    }
  }

  /** Passes an image of a gate that is not (or no longer) armed unless it overlaps a gap no observer verified. */
  private admitUnarmed(
    fromMs: number,
    toMs: number,
    kind: 'frame' | 'capture',
  ): SecretFrameVerdict {
    if (this.inUnverifiedGap(fromMs, toMs))
      return this.withhold(kind, toMs, 'secret-not-verified')
    // A late image of a replaced document stays withheld when a frame from another origin was drawn there.
    if (this.overlapsCrossOrigin(fromMs, toMs))
      return this.withhold(kind, toMs, 'cross-origin-frame')
    return 'pass'
  }

  /** Whether `[fromMs, toMs]` touches a time no observer verified (the gap a document replacement left). */
  private inUnverifiedGap(fromMs: number, toMs: number): boolean {
    return this.unverifiedGaps.some(
      ([start, end]) => fromMs <= end && toMs >= start,
    )
  }

  /** Whether `[fromMs, toMs]` touches a known unsafe time, or follows the first one after a failure. */
  private overlapsUnsafe(fromMs: number, toMs: number): boolean {
    if (this.firstUnsafeMs !== undefined && toMs >= this.firstUnsafeMs)
      return true
    if (this.openSinceMs !== null && toMs >= this.openSinceMs) return true
    return this.intervals.some(([start, end]) => fromMs <= end && toMs >= start)
  }

  /**
   * Evaluates an expression in the page for {@link refresh}.
   * @throws When the page gives no answer; {@link failUnanswered} judges why.
   */
  private async ask(expression: string): Promise<unknown> {
    this.assertAskable()
    return this.options.evaluate(expression, SECRET_FRAME_OBSERVER_TIMEOUT_MS)
  }

  /** Throws while no question may go to the page. Called right before each one. */
  private assertAskable(): void {
    // Chrome would hold the question for the whole wait.
    if (this.isDocumentAwaited)
      throw new Error('The page waits for its next document')
    if (this.otherSite.isOpen) throw new Error('The page shows another site')
  }

  /** Installs one observer in the document that stands, which holds what the learner typed: another site never gets it. Called by {@link arm} and {@link watchInNewDocument}. */
  private install({
    selector,
    global,
    secretValue,
  }: (typeof this.observers)[number]): Promise<unknown> {
    const { evaluate, evaluateInOwnDocument = evaluate } = this.options
    return evaluateInOwnDocument(
      observerInstallExpression(selector, global, secretValue),
      SECRET_FRAME_OBSERVER_TIMEOUT_MS,
    )
  }

  /**
   * Fails the gate because the page gave no answer, unless it waited for its next document since it was asked: the image is then withheld without a verification, and the next one asks again.
   * @param askedAtMs - When the question was sent (host clock).
   */
  private failUnanswered(askedAtMs: number): void {
    const hasMovedOn =
      this.isDocumentAwaited ||
      this.otherSite.isOpen ||
      this.documentWaitEndedMs >= askedAtMs
    if (hasMovedOn) return
    this.fail('observer-unanswered', -Infinity)
  }

  /** Asks every armed observer for its record; an unanswered or lost observer fails the gate ({@link failUnanswered}). */
  private async refresh(): Promise<void> {
    const askedAtMs = Date.now()
    try {
      const reports = (await Promise.all(
        this.observers.map((observer) =>
          this.ask(
            `window[${JSON.stringify(observer.global)}]?.query() ?? null`,
          ),
        ),
      )) as (ObserverReport | null)[]
      const answered = reports.filter(
        (report): report is ObserverReport => typeof report?.now === 'number',
      )
      if (answered.length < reports.length) {
        // A new document has no observer and no password control; only the same document losing its observer is a failure.
        if (await this.documentWasReplaced()) {
          await this.continueInNewDocument()
          return
        }
        this.failUnanswered(askedAtMs)
        return
      }
      // The oldest answer is what every observer vouches for.
      this.replacementsInRow = 0
      this.lastAnswerMs = Math.min(...answered.map((report) => report.now))
      this.intervals = answered.flatMap((report) => report.unsafe)
      const opens = answered.flatMap((report) =>
        report.open === null ? [] : [report.open],
      )
      this.openSinceMs = opens.length > 0 ? Math.min(...opens) : null
      // A drawn frame from another origin withholds images; it never fails the gate.
      this.crossOriginIntervals = answered.flatMap(
        (report) => report.crossOrigin ?? [],
      )
      const crossOpens = answered.flatMap((report) =>
        typeof report.crossOriginOpen !== 'number'
          ? []
          : [report.crossOriginOpen],
      )
      this.crossOriginOpenSinceMs =
        crossOpens.length > 0 ? Math.min(...crossOpens) : null
      const earliest = Math.min(
        ...opens,
        ...this.intervals.map(([start]) => start),
      )
      if (Number.isFinite(earliest))
        this.fail(
          answered.find(
            (report) => report.open !== null || report.unsafe.length > 0,
          )?.reason ?? 'control-not-password',
          earliest,
        )
    } catch {
      this.failUnanswered(askedAtMs)
    }
  }

  /** Asks the page for its document's time origin and compares it with the one the observer was installed in; `false` when the page cannot answer. */
  private async documentWasReplaced(): Promise<boolean> {
    if (this.documentOrigin === undefined) return false
    try {
      const origin = await this.ask('performance.timeOrigin')
      return typeof origin === 'number' && origin !== this.documentOrigin
    } catch {
      return false
    }
  }

  /**
   * Keeps checking images after the page loaded a new document (a sign-in that redirects, a form that posts).
   *
   * The control that received the secret is gone with the old document, but the new page may render the value (a server-rendered echo). Every value the learner typed is watched again in the new document: its rendered text of every reachable root and its plain controls, with a baseline of zero, because the value was never page text there. Images stay held until a verification answered after their capture, and the time between the old observers' last answer and the new ones' installation stays an unverified gap.
   * A value the host does not know (an arm without `secretValue`) cannot be watched again; the gate then has nothing to check there. A gate that already failed stays failed; a later secret operation arms it again.
   * A page that asks for a further document at once (a page that only leads on) may not answer here either: the values are then watched in that one.
   */
  private async continueInNewDocument(): Promise<void> {
    if (this.failureReason !== undefined) return
    // A page that keeps replacing its document cannot be verified: the gate fails instead of looping.
    if (++this.replacementsInRow > SECRET_FRAME_MAX_REPLACEMENTS_IN_A_ROW) {
      this.fail('observer-unanswered', -Infinity)
      return
    }
    // Each distinct typed value is watched once, whichever controls received it.
    const values = [
      ...new Set(
        this.observers.flatMap((observer) =>
          observer.secretValue === undefined ? [] : [observer.secretValue],
        ),
      ),
    ]
    const replacedOrigin = this.documentOrigin
    this.retireObserversExcept(undefined)
    this.documentOrigin = undefined
    const isEachValueWatched = await this.watchInNewDocument(values)
    if (this.observers.length === 0) return
    if (!isEachValueWatched) {
      // The next verification finds a document other than the replaced one and watches every value there.
      this.documentOrigin = replacedOrigin
      return
    }
    // No image is verified until the new observers answered: the gap runs to the end of their installation.
    const gap = this.unverifiedGaps.at(-1)
    if (gap) gap[1] = Date.now()
    // Ask once now, so the answer is current and a copy the page already shows fails at once.
    await this.refresh()
  }

  /**
   * Installs an observer for each value the learner typed in the document that took the place of the one they typed in. Called by {@link continueInNewDocument}.
   * @param values - The distinct values; every one gets its entry, also when the page did not answer.
   * @returns `false` when the page gave no answer for one of them.
   */
  private async watchInNewDocument(values: string[]): Promise<boolean> {
    let isEachValueWatched = true
    for (const secretValue of values) {
      const entry = {
        selector: null,
        global: `${SECRET_FRAME_OBSERVER_GLOBAL}${++this.observersInstalled}`,
        secretValue,
      }
      this.observers.push(entry)
      const askedAtMs = Date.now()
      try {
        this.assertAskable()
        const result = (await this.install(entry)) as
          { ok?: boolean; origin?: number } | null | undefined
        // Another site stands there: the value is watched again in the next document.
        if (result === undefined) isEachValueWatched = false
        else if (result?.ok !== true)
          this.fail('observer-unanswered', -Infinity)
        else this.documentOrigin = result.origin
      } catch {
        isEachValueWatched = false
        this.failUnanswered(askedAtMs)
      }
    }
    return isEachValueWatched
  }

  /**
   * Forgets the observers of a document that was replaced and records the time they could no longer vouch for.
   * Images captured after the old observers last vouched for the page and before this point (a show-password toggle followed at once by a submit that navigates) were never verified.
   * @param keep - The observer just installed in the new document, which stays.
   */
  private retireObserversExcept(
    keep: (typeof this.observers)[number] | undefined,
  ): void {
    // What the old document's observers saw of frames from another origin outlives them; past the cap the oldest are merged, never dropped, so a late image of an early interval stays withheld.
    this.retiredCrossOriginIntervals = coalesceOldestIntervals(
      [
        ...this.retiredCrossOriginIntervals,
        ...this.crossOriginIntervals,
        ...(this.crossOriginOpenSinceMs === null
          ? []
          : [[this.crossOriginOpenSinceMs, Date.now()] as const]),
      ],
      SECRET_FRAME_RETIRED_INTERVALS_MAX,
    )
    this.crossOriginIntervals = []
    this.crossOriginOpenSinceMs = null
    this.unverifiedGaps.push([
      this.lastAnswerMs > 0 ? this.lastAnswerMs : this.armedAtMs,
      Date.now(),
    ])
    this.observers = keep ? [keep] : []
    this.intervals = []
    this.openSinceMs = null
    this.lastAnswerMs = 0
  }

  /** Stops capture for the rest of the run from `fromMs` on and reports the failure once. */
  private fail(reason: SecretFrameFailureReason, fromMs: number): void {
    if (reason === 'observer-unanswered') this.counts.failures += 1
    this.failureReason ??= reason
    this.firstUnsafeMs = Math.min(this.firstUnsafeMs ?? Infinity, fromMs)
    if (this.failureReported) return
    this.failureReported = true
    this.options.onFailure?.(this.failureReason)
  }
}
