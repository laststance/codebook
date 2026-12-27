import type { NonCodeRegion } from './textRegionsOf'

/** What begins PHP code in a file: `<?php` with a blank behind it, `<?=`, or the short `<?`. `<?xml` begins none. */
const OPEN_TAG = /<\?(?:php(?=\s|$)|=|(?=\s|$))/gi
/**
 * What no longer is code: the end of the code, a comment, a text in quotes, a heredoc or nowdoc with its label, or what stands behind `__halt_compiler();`.
 * `#[` begins an attribute, which is code.
 */
const LEAVING_CODE =
  /\?>|\/\/|#(?!\[)|\/\*|['"`]|<<<[ \t]*(["']?)([A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)\1(?=\r?\n)|\b__halt_compiler\s*\(\s*\)\s*(?:;|\?>)/gi
/** The end of a comment of one line, which the end of the code ends too. */
const LINE_COMMENT_END = /\r|\n|\?>/g

/** Finds a pattern from a place on. @returns The place after the match; the text's end when none comes, as PHP reads a text or a comment that nobody closed. Called by {@link endOfRegion}. */
function endBehind(text: string, pattern: RegExp, from: number): number {
  pattern.lastIndex = from
  return pattern.test(text) ? pattern.lastIndex : text.length
}

/** Tells what begins at a place inside a text or inside the code of its braces: another text, or braces. Called by {@link endOfQuoted}. @returns The sign that closes it later, as it opened. */
function openedAt(
  text: string,
  index: number,
  inside: string,
): string | undefined {
  if (inside === '{')
    return /["'`{]/.test(text[index]!) ? text[index] : undefined
  return inside !== "'" && text.startsWith('{$', index) ? '{' : undefined
}

/** Finds the end of a text that begins with a quote. In double quotes and backticks `{$` holds code until its brace closes, with texts of its own (`"{$row["name"]}"`). Called by {@link endOfRegion}. @returns The place after its closing quote. @example endOfQuoted("'it\\'s' . $b", 0) // => 7 */
function endOfQuoted(text: string, start: number): number {
  // What stands open, the innermost last: a quote, or a brace of the code inside a text.
  const open = [text[start]!]
  let index = start + 1
  while (index < text.length && open.length > 0) {
    const inside = open.at(-1)!
    const opened = openedAt(text, index, inside)
    if (text[index] === (inside === '{' ? '}' : inside)) open.pop()
    else if (opened !== undefined) open.push(opened)
    else if (inside !== '{' && text[index] === '\\') index++
    index++
  }
  return Math.min(index, text.length)
}

/** Finds the end of a heredoc or nowdoc: its label at the beginning of a line, which since PHP 7.3 can be indented and can have more code behind it. Called by {@link endOfRegion}. */
function endOfHeredoc(text: string, label: string, from: number): number {
  return endBehind(
    text,
    new RegExp(`\\n[ \\t]*${label}(?![\\w\\u0080-\\uffff])`, 'g'),
    from,
  )
}

/** Finds where a comment or a text ends that {@link LEAVING_CODE} found. Called by {@link phpRegionsOf}. */
function endOfRegion(text: string, found: RegExpExecArray): number {
  const [opening, , label] = found
  if (label !== undefined)
    return endOfHeredoc(text, label, found.index + opening.length)
  if (opening === '/*') return endBehind(text, /\*\//g, found.index + 2)
  if (opening === '//' || opening === '#') {
    const end = endBehind(text, LINE_COMMENT_END, found.index)
    const closing = /(?:\r|\n|\?>)$/.exec(text.slice(found.index, end))
    return end - (closing?.[0].length ?? 0)
  }
  return endOfQuoted(text, found.index)
}

/** Finds the end of what a file prints as it is: behind the next opening tag. Called by {@link phpRegionsOf}. */
const endOfInlineHtml = (text: string, start: number): number =>
  endBehind(text, OPEN_TAG, start)

/**
 * Lists the comments and texts of a PHP file, and what stands outside of its code.
 *
 * Why it exists: PHP writes texts in ways no other language here does (heredocs, texts over lines, code in the braces of a text), a `#[` begins an attribute and no comment, and a quote or a brace in the page around the code means nothing. Read as C, the rest of such a file turns inside out, and a secret in it counts as code.
 * Called by {@link textRegionsOf} for `.php`.
 *
 * @param text - The whole file. One without an opening tag is read as a part of the code, as an excerpt is given.
 * @returns The regions in order. What stands outside of the code is one `text` from the closing tag (or the file's beginning) to the next opening tag, both tags included; a text or a comment that nobody closes goes to the end.
 * @example
 * phpRegionsOf("<?php run('a') // b") // => [{ start: 0, end: 5, kind: 'text' }, { start: 10, end: 13, kind: 'text' }, { start: 15, end: 19, kind: 'comment' }]
 */
export function phpRegionsOf(text: string): NonCodeRegion[] {
  const regions: NonCodeRegion[] = []
  const isExcerpt = text.search(OPEN_TAG) === -1
  if (!isExcerpt)
    regions.push({ start: 0, end: endOfInlineHtml(text, 0), kind: 'text' })
  const leaving = new RegExp(LEAVING_CODE)
  leaving.lastIndex = regions[0]?.end ?? 0
  for (
    let found = leaving.exec(text);
    found !== null;
    found = leaving.exec(text)
  ) {
    const [opening] = found
    const start = found.index
    const isComment = /^(?:\/|#)/.test(opening)
    let end: number
    // Behind `__halt_compiler();` stands data, whatever it looks like.
    if (opening.length > 3 && /^__/.test(opening)) end = text.length
    else if (opening === '?>') end = endOfInlineHtml(text, start)
    else end = endOfRegion(text, found)
    regions.push({ start, end, kind: isComment ? 'comment' : 'text' })
    leaving.lastIndex = end
  }
  return regions
}
