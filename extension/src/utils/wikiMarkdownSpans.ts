import { CHECKED_MARK } from './wikiAnswerText'

/** A link to cited lines, as the page shows it beside the sentence. */
export type WikiCitationLink = { label: string; title: string; uri: string }

/** A run of an answer's text in one style, or a citation. */
export type WikiSpan =
  | { text: string; isCode?: true; isStrong?: true; isEmphasis?: true }
  | { citation: WikiCitationLink }

/** A piece of a line while its styles are looked for: text, code, a citation, or signs that may open or close a style. */
type Piece =
  | { kind: 'text' | 'code'; text: string }
  | { kind: 'citation'; citation: WikiCitationLink }
  | { kind: 'sign'; text: string; canOpen: boolean; canClose: boolean }

/** Signs of a style, code, a mark or an escaped character; any other text runs up to the next of them. */
const NEXT_PIECE =
  /\\[!-/:-@[-`{-~]|`+|\[\[S\d+:\d+(?:-\d+)?\]\]|\*+|_+|[^\\`*_[]+|[^]/g
const WORD_CHARACTER = /[A-Za-z0-9]/

/** Finds for each run of backticks the next one of the same length, from the end, so no run is looked for twice. Called by {@link piecesOf}. */
function closingBackticksOf(tokens: readonly string[]): Map<number, number> {
  const closing = new Map<number, number>()
  const nextOfLength = new Map<number, number>()
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index]!
    if (!token.startsWith('`')) continue
    const next = nextOfLength.get(token.length)
    if (next !== undefined) closing.set(index, next)
    nextOfLength.set(token.length, index)
  }
  return closing
}

/** Tells what a run of `*` or `_` can do: open a style before a word, close one after it. A longer run than `**`, and one inside a word (`snake_case`, `a*b`), is text. Called by {@link piecesOf}. */
function signOf(sign: string, before: string, after: string): Piece {
  const isStyle = sign.length <= 2
  return {
    kind: 'sign',
    text: sign,
    canOpen: isStyle && /\S/.test(after) && !WORD_CHARACTER.test(before),
    canClose: isStyle && /\S/.test(before) && !WORD_CHARACTER.test(after),
  }
}

/** Reads one token that is no code. Called by {@link piecesOf}. @example pieceOf(['a ', '**', 'b'], 1, citationOf).kind // => 'sign' */
function pieceOf(
  tokens: readonly string[],
  index: number,
  citationOf: (mark: string) => WikiCitationLink | undefined,
): Piece {
  const token = tokens[index]!
  const mark = /^\[\[(S[\d:-]+)\]\]$/.exec(token)?.[1]
  const citation = mark === undefined ? undefined : citationOf(mark)
  if (citation) return { kind: 'citation', citation }
  if (/^[*_]/.test(token)) {
    const before = tokens[index - 1] ?? ''
    const after = tokens[index + 1] ?? ''
    return signOf(token, before.slice(-1), after.slice(0, 1))
  }
  // An escaped sign is the sign itself.
  return { kind: 'text', text: /^\\./.test(token) ? token.slice(1) : token }
}

/** Cuts a text into its pieces. Called by {@link wikiMarkdownSpans}. */
function piecesOf(
  text: string,
  citationOf: (mark: string) => WikiCitationLink | undefined,
): Piece[] {
  const tokens = text.match(NEXT_PIECE) ?? []
  const closing = closingBackticksOf(tokens)
  const pieces: Piece[] = []
  for (let index = 0; index < tokens.length; index++) {
    const codeEnd = closing.get(index)
    if (codeEnd === undefined) {
      pieces.push(pieceOf(tokens, index, citationOf))
      continue
    }
    const code = tokens.slice(index + 1, codeEnd).join('')
    // A mark inside code is no part of it.
    pieces.push({ kind: 'code', text: code.replace(CHECKED_MARK, '').trim() })
    index = codeEnd
  }
  return pieces
}

/** Pairs the signs that open and close a style. Every sign is looked at once, so a text of nothing but signs costs no more than any other. Called by {@link wikiMarkdownSpans}. @returns Each paired sign's place with whether it opens. */
function pairedSignsOf(
  pieces: readonly Piece[],
): Map<number, 'open' | 'close'> {
  const paired = new Map<number, 'open' | 'close'>()
  const openAt = new Map<string, number>()
  for (const [index, piece] of pieces.entries()) {
    if (piece.kind !== 'sign') continue
    const open = openAt.get(piece.text)
    if (piece.canClose && open !== undefined && open < index - 1) {
      paired.set(open, 'open')
      paired.set(index, 'close')
      // A style that opened inside this one and did not close there closes nowhere.
      for (const [sign, place] of openAt) if (place >= open) openAt.delete(sign)
    } else if (piece.canOpen) openAt.set(piece.text, index)
  }
  return paired
}

/** The styles of a run of text. */
type SpanStyle = { isCode?: true; isStrong?: true; isEmphasis?: true }

/** Gives the style of a piece inside the styles that are open. Called by {@link wikiMarkdownSpans}. @example styleOf('code', { strong: 1, emphasis: 0 }) // => { isCode: true, isStrong: true } */
function styleOf(
  kind: Piece['kind'],
  open: { strong: number; emphasis: number },
): SpanStyle {
  return {
    ...(kind === 'code' ? { isCode: true as const } : {}),
    ...(open.strong > 0 ? { isStrong: true as const } : {}),
    ...(open.emphasis > 0 ? { isEmphasis: true as const } : {}),
  }
}

/** Adds a text to the runs: to the last one when that has the same style, else as a run of its own. Called by {@link wikiMarkdownSpans}. @example addText(spans, 'a', {}) */
function addText(spans: WikiSpan[], text: string, style: SpanStyle): void {
  if (!text) return
  const last = spans.at(-1)
  const isSameStyle =
    last !== undefined &&
    'text' in last &&
    last.isCode === style.isCode &&
    last.isStrong === style.isStrong &&
    last.isEmphasis === style.isEmphasis
  if (isSameStyle) last.text += text
  else spans.push({ text, ...style })
}

/**
 * Reads the text of one paragraph, heading, list item or table cell: code, strong, emphasis and citations. Everything else, HTML, links and images included, stays the text it is.
 * Called by {@link wikiMarkdownBlocks} for each of them.
 * @param text - The Markdown of the paragraph.
 * @param citationOf - Gives the link of a checked mark.
 * @returns The runs in order, neighbours of one style as one.
 * @example wikiMarkdownSpans('**Five** rows', () => undefined) // => [{ text: 'Five', isStrong: true }, { text: ' rows' }]
 */
export function wikiMarkdownSpans(
  text: string,
  citationOf: (mark: string) => WikiCitationLink | undefined,
): WikiSpan[] {
  const pieces = piecesOf(text, citationOf)
  const paired = pairedSignsOf(pieces)
  const spans: WikiSpan[] = []
  const open = { strong: 0, emphasis: 0 }
  for (const [index, piece] of pieces.entries()) {
    const pairing = paired.get(index)
    if (piece.kind === 'citation') spans.push({ citation: piece.citation })
    // A paired sign opens or closes its style and is not shown; any other stays text.
    else if (pairing)
      open[piece.text.length === 2 ? 'strong' : 'emphasis'] +=
        pairing === 'open' ? 1 : -1
    else addText(spans, piece.text, styleOf(piece.kind, open))
  }
  return spans
}
