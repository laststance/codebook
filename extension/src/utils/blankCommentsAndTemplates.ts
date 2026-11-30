/** Every character a multiline regular expression's `^` reads as a line break: ECMAScript's line terminators. */
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/

/** What becomes of a template literal's `${…}` parts: blanked with the template's text, or kept as the code they are. */
type TemplateSubstitutions = 'blank' | 'keep'

/**
 * Blanks a module source's comments, template literals (nested templates and their `${…}` parts included, unless `substitutions` keeps those parts) and quoted strings continued onto another line, with spaces that keep every line break and character position, so that only code can read as an import declaration. Other quoted strings stay, since a declaration's specifier and its quoted export names are strings. Regular expression literals are not parsed.
 * Why: an import written in a comment or in a test's source fixture bound a name, and a nested template's inner backticks ended the masking early (Cycle 0052 tasks 87, 88); a `${…}` part runs as code, so a reader of calls keeps it (Cycle 0156 /gstack-ship pass 3: a `require('vitest')` in one was missed).
 * Called by {@link sourceImportBindings} and the other readers of declarations, and with `'keep'` by {@link listLiteralLoadCalls}.
 * @param sourceText - A module's source.
 * @param substitutions - `'blank'` (the default) blanks each template whole; `'keep'` blanks its text, its backticks and the `${` and `}` around each part, and leaves each part's code, whose own comments, templates and strings continued onto another line are blanked as anywhere else.
 * @returns The source with its comments and template literals blanked.
 * @example
 * blankCommentsAndTemplates("a // b\nc `d ${`e`}`")
 * // => 'a     \nc           '
 * blankCommentsAndTemplates('c `d ${e}`', 'keep')
 * // => 'c      e  '
 */
export function blankCommentsAndTemplates(
  sourceText: string,
  substitutions: TemplateSubstitutions = 'blank',
): string {
  const spans: Array<[number, number]> = []
  scanCode(sourceText, 0, spans, false, substitutions)
  const characters = sourceText.split('')
  for (const [from, to] of spans)
    for (let index = from; index < to; index += 1)
      if (characters[index] !== '\n') characters[index] = ' '
  return characters.join('')
}

/**
 * Walks code from `start` to the source's end or, inside a template's `${…}`, to the brace that closes it, recording the comments and templates it passes; called by {@link blankCommentsAndTemplates} and {@link templateEnd}.
 * @param substitutions - Passed to {@link skipNonCode}, so a template nested in kept code keeps its own `${…}` parts too.
 * @returns The index after the code.
 * @example
 * scanCode('{ a } b }', 0, spans, true, 'keep') // => 9: the `}` after b closes the `${…}` part
 */
function scanCode(
  text: string,
  start: number,
  spans: Array<[number, number]>,
  isInsideTemplate: boolean,
  substitutions: TemplateSubstitutions,
): number {
  let depth = 0,
    index = start
  while (index < text.length) {
    const skipped = skipNonCode(text, index, spans, substitutions)
    if (skipped !== index) {
      index = skipped
      continue
    }
    if (text[index] === '{') depth += 1
    else if (text[index] === '}') {
      // Inside a template's `${…}`, the brace that closes it ends this code.
      if (isInsideTemplate && depth === 0) return index + 1
      depth -= 1
    }
    index += 1
  }
  return index
}

/**
 * Skips the comment, quoted string or template literal that starts at `index`, recording comments and templates as spans to blank; called by {@link scanCode}.
 * @param substitutions - Passed to {@link templateEnd} for a template.
 * @returns The index after it, or `index` when none starts there.
 * @example
 * skipNonCode('a // b', 2, spans, 'blank') // => 6, spans gains [2, 6]
 */
function skipNonCode(
  text: string,
  index: number,
  spans: Array<[number, number]>,
  substitutions: TemplateSubstitutions,
): number {
  const pair = text.slice(index, index + 2),
    character = text[index]
  if (character === "'" || character === '"') {
    const end = stringEnd(text, index)
    // A string continued onto another line, or holding a raw U+2028/U+2029 that a multiline `^` reads as a line break, could start that line with `import`; one on a single line never starts a line, and a specifier never spans lines (Cycle 0052 tasks 91, 93).
    if (LINE_TERMINATOR.test(text.slice(index, end))) spans.push([index, end])
    return end
  }
  // A template records its own spans: the whole literal, or only its text when its `${…}` parts stay code.
  if (character === '`') return templateEnd(text, index, spans, substitutions)
  const end =
    pair === '//'
      ? lineEnd(text, index)
      : pair === '/*'
        ? blockCommentEnd(text, index)
        : index
  if (end !== index) spans.push([index, end])
  return end
}

/** The index of the line break that ends a line comment, or the source's end. */
function lineEnd(text: string, index: number): number {
  const lineBreak = text.indexOf('\n', index)
  return lineBreak === -1 ? text.length : lineBreak
}

/** The index after a block comment's `*\/`, or the source's end. */
function blockCommentEnd(text: string, index: number): number {
  const close = text.indexOf('*/', index + 2)
  return close === -1 ? text.length : close + 2
}

/** The index after a quoted string's closing quote; an unclosed string ends at its line break. */
function stringEnd(text: string, index: number): number {
  const quote = text[index]
  let cursor = index + 1
  while (
    cursor < text.length &&
    text[cursor] !== quote &&
    text[cursor] !== '\n'
  )
    cursor += escapeLength(text, cursor)
  return text[cursor] === quote ? cursor + 1 : cursor
}

/** How far a string's cursor moves: past an escape and the character it escapes, a backslash and a CRLF line continuation being one escape (Cycle 0052 task 91); one character otherwise. */
function escapeLength(text: string, cursor: number): number {
  if (text[cursor] !== '\\') return 1
  return text.startsWith('\r\n', cursor + 1) ? 3 : 2
}

/**
 * Records a template literal as spans to blank and gives the index after its closing backtick; an unclosed one ends at the source's end. Called by {@link skipNonCode}.
 * With `'blank'` the whole literal is one span, its `${…}` parts (and the templates nested in them) passed whole; with `'keep'` each text part is a span (from a backtick or the `}` that closes a part to the next `${` or backtick), and each `${…}` part is walked as code, recording its own comments and templates.
 * @param substitutions - Whether the `${…}` parts are blanked with the template or kept as code ({@link blankCommentsAndTemplates}).
 * @returns The index after the template.
 * @example
 * templateEnd('`d ${e}`', 0, spans, 'blank') // => 8, spans gains [0, 8]
 * templateEnd('`d ${e}`', 0, spans, 'keep')  // => 8, spans gains [0, 5] and [6, 8]
 */
function templateEnd(
  text: string,
  index: number,
  spans: Array<[number, number]>,
  substitutions: TemplateSubstitutions,
): number {
  let cursor = index + 1,
    partStart = index
  while (cursor < text.length && text[cursor] !== '`') {
    if (text[cursor] === '\\') cursor += 2
    else if (text.startsWith('${', cursor)) {
      // A kept part ends the text before it, and its code records its own spans; a blanked one is passed whole.
      if (substitutions === 'keep') spans.push([partStart, cursor + 2])
      cursor = scanCode(
        text,
        cursor + 2,
        substitutions === 'keep' ? spans : [],
        true,
        substitutions,
      )
      partStart = cursor - 1
    } else cursor += 1
  }
  const end = Math.min(cursor + 1, text.length)
  spans.push([substitutions === 'keep' ? partStart : index, end])
  return end
}
