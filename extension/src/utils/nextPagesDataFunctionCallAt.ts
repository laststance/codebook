import {
  NEXT_PAGES_TRACED_AWAIT_WINDOW_CHARS,
  NEXT_PAGES_TRACED_CALL_CHARS,
} from '../constants'
import type { ZeroBasedColumn, ZeroBasedLine } from '../domainTypes'

/**
 * The place where Next's Pages renderer calls a page's data function, up to the call itself: a traced span that names the function and the page's route.
 *
 * Why by its shape: the span's name (`getServerSideProps ${pathname}`) and its `next.route` attribute are strings and stay as written, while the renderer of Next 13 and 14 is minified, so the tracer's constant, the route's variable and the called function have other names in each version. No other text of Next's runtimes has this shape: the tracer's constants hold no call, and a page that declares its data function traces nothing.
 */
const TRACED_DATA_FUNCTION_CALL =
  /trace\([\w$.]+\.(getServerSideProps|getStaticProps),\{spanName:`\1 \$\{([\w$]+)\}`,attributes:\{"next\.route":[\w$]+\}\},\(*(?:async ?)?\(\)=>/
/** {@link TRACED_DATA_FUNCTION_CALL} at the end of a text: what stands before the called function's name. */
const BEFORE_DATA_FUNCTION_CALL = new RegExp(
  `${TRACED_DATA_FUNCTION_CALL.source}$`,
)

/** The data function a renderer frame calls, and which text told. */
export type NextPagesDataFunctionCall = {
  dataFunction: 'getServerSideProps' | 'getStaticProps'
  /** `call`: the frame is the call (`getServerSideProps(…`); `traced-await`: the frame awaits the traced call (`trace(trace_constants.RenderSpan.getServerSideProps,…`). */
  form: 'call' | 'traced-await'
  /** The renderer's variable that holds the route of the page it renders, in scope on the frame of the traced call: a plain identifier, never the request, headers or cookies. */
  pageExpression: string
}

/** Reads a match of {@link TRACED_DATA_FUNCTION_CALL}; called by {@link nextPagesDataFunctionCallAt}. */
function callOf(
  match: RegExpExecArray | null,
  form: NextPagesDataFunctionCall['form'],
): NextPagesDataFunctionCall | undefined {
  const [, dataFunction, pageExpression] = match ?? []
  if (dataFunction === undefined || pageExpression === undefined)
    return undefined
  return {
    dataFunction:
      dataFunction === 'getStaticProps'
        ? 'getStaticProps'
        : 'getServerSideProps',
    form,
    pageExpression,
  }
}

/**
 * Says whether a script's text is Next's Pages renderer as Codebook knows it: it holds the traced call of at least one data function.
 *
 * Why it exists: when Next changes the renderer's call sites, a frame of it can no longer be told apart from the page component's render, and a hit must not be called "outside the data function" on that basis; and a script the proxy never announced is taken for the renderer by its text. Called by {@link pagesDataFunctionHitVerdictOf} and by {@link ConfiguredBrowserRun}.
 * @param rendererText - The source text of a script (`Debugger.getScriptSource`).
 * @returns `true` for a text with such a call; `false` for any other text, also for a runtime that holds only the tracer's constants and for a page module.
 * @example
 * holdsNextPagesDataFunctionCall('RenderSpan.getStaticProps="Render.getStaticProps"') // => false
 * holdsNextPagesDataFunctionCall('export async function getServerSideProps({ query }) {') // => false
 */
export function holdsNextPagesDataFunctionCall(rendererText: string): boolean {
  return TRACED_DATA_FUNCTION_CALL.test(rendererText)
}

/** V8 counts these as line terminators when it numbers the lines of a script; global, so one pass meets each in turn. */
const LINE_TERMINATORS = new RegExp(
  `\\r\\n|[\\n\\r${String.fromCharCode(0x2028, 0x2029)}]`,
  'g',
)

/** Where each line of a text starts and ends (its terminator excluded), line `i` being `text.slice(lineStarts[i], lineEnds[i])`. */
type LineIndex = {
  text: string
  lineStarts: readonly number[]
  lineEnds: readonly number[]
}

/** The text numbered last: the frames of one hit, and the hits of one run, ask the same renderer text again and again; it is kept until a different text is asked. */
let lastLineIndex: LineIndex | undefined

/**
 * Says which data function the source of Next's Pages renderer calls at a frame's location, if any.
 *
 * Why it exists: the data-function call frame is a renderer frame, and only the renderer's text at the frame's location can tell it from the other renderer frames (`render`, `get`, the component render path). Called by {@link pagesDataFunctionHitVerdictOf} for each renderer frame of a hit.
 * The lines of the text are numbered once and kept until a different text is asked, so the many frames of a hit cost one pass over the renderer text (about 1 MiB), not one per frame.
 * @param rendererText - The source text of the renderer script (`Debugger.getScriptSource`).
 * @param lineNumber - 0-based line of the frame's location.
 * @param columnNumber - 0-based column of the frame's location.
 * @returns
 * - `form: 'call'` when the traced call ends right before the location, so the frame is the call of the data function
 * - `form: 'traced-await'` when the traced call begins there, or a few characters after
 * - `undefined` for any other location, a location past the text, and an empty text
 * @example
 * // a renderer whose line 0 is: trace(t.x.getStaticProps,{spanName:`getStaticProps ${a}`,attributes:{"next.route":a}},()=>I({params})
 * nextPagesDataFunctionCallAt(text, 0, 90) // => { dataFunction: 'getStaticProps', form: 'call', pageExpression: 'a' }
 * nextPagesDataFunctionCallAt('render(req,res)', 0, 0) // => undefined
 */
export function nextPagesDataFunctionCallAt(
  rendererText: string,
  lineNumber: ZeroBasedLine,
  columnNumber: ZeroBasedColumn,
): NextPagesDataFunctionCall | undefined {
  const line = lineOf(rendererText, lineNumber)
  const before = line.slice(
    Math.max(0, columnNumber - NEXT_PAGES_TRACED_CALL_CHARS),
    columnNumber,
  )
  const call = callOf(BEFORE_DATA_FUNCTION_CALL.exec(before), 'call')
  if (call) return call
  const traced = TRACED_DATA_FUNCTION_CALL.exec(
    line.slice(columnNumber, columnNumber + NEXT_PAGES_TRACED_CALL_CHARS),
  )
  // A call that begins farther on belongs to another place of the line.
  return traced && traced.index < NEXT_PAGES_TRACED_AWAIT_WINDOW_CHARS
    ? callOf(traced, 'traced-await')
    : undefined
}

/** Reads one line of a text as V8 numbers its lines, `''` past the last; the text's lines are numbered once and kept for the next lookup of the same text. */
function lineOf(text: string, lineNumber: ZeroBasedLine): string {
  // A different text replaces the kept numbering; the same text (the common case) reuses it.
  if (lastLineIndex?.text !== text) lastLineIndex = lineIndexOf(text)
  const start = lastLineIndex.lineStarts[lineNumber]
  return start === undefined
    ? ''
    : text.slice(start, lastLineIndex.lineEnds[lineNumber])
}

/** Numbers the lines of a text in one linear pass over its terminators. */
function lineIndexOf(text: string): LineIndex {
  const lineStarts = [0]
  const lineEnds: number[] = []
  // Each terminator ends one line and starts the next; `\r\n` counts once.
  for (const terminator of text.matchAll(LINE_TERMINATORS)) {
    lineEnds.push(terminator.index)
    lineStarts.push(terminator.index + terminator[0].length)
  }
  lineEnds.push(text.length)
  return { text, lineStarts, lineEnds }
}
