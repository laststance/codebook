import type { TextRegion } from './textRegionsOf'

/** What a place of a script stands in: commands, a text in double quotes, or `${ … }` inside such a text. */
type ShellLayer = {
  kind: 'commands' | 'text' | 'variable'
  parentheses: number
}

/** The state of one reading. */
type ShellScan = {
  text: string
  /** The layers around the place, the script itself first. */
  layers: ShellLayer[]
  regions: TextRegion[]
  /** Where the outermost open text begins. */
  textStart: number
}

const HEREDOC = /<<(?!<)[-~]?[ \t]*(["'\\]?)([A-Za-z_]\w*)\1[^\n]*\n/y
/** A single-quoted text; `$'…'` knows escapes, the other none. */
const SINGLE_QUOTED = /\$'(?:\\[^]|[^'\\])*'|'[^']*'/y

/** Matches a pattern at one place. Called by {@link stepInCommands}. @returns The place after the match. */
function endOfMatch(
  pattern: RegExp,
  text: string,
  at: number,
): number | undefined {
  pattern.lastIndex = at
  return pattern.test(text) ? pattern.lastIndex : undefined
}

/** Finds the end of a text between two marks. Called by {@link stepInCommands}. @returns `undefined` when none begins there. */
function heredocEndAt(text: string, at: number): number | undefined {
  HEREDOC.lastIndex = at
  const found = text[at - 1] === '<' ? null : HEREDOC.exec(text)
  if (!found) return undefined
  const end = new RegExp(`^[ \\t]*${found[2]!}[ \\t]*$`, 'm').exec(
    text.slice(HEREDOC.lastIndex),
  )
  return end ? HEREDOC.lastIndex + end.index + end[0].length : text.length
}

/** Goes past a comment, a single-quoted text or a text between two marks, and lists it when the script itself holds it. Called by {@link stepInCommands}. @returns The place after it; `undefined` when none begins there. */
function passRegion(scan: ShellScan, at: number): number | undefined {
  const { text, layers, regions } = scan
  const isComment = text[at] === '#' && /^[\s;]?$/.test(text[at - 1] ?? '')
  const lineEnd = text.indexOf('\n', at)
  const end = isComment
    ? lineEnd === -1
      ? text.length
      : lineEnd
    : (endOfMatch(SINGLE_QUOTED, text, at) ?? heredocEndAt(text, at))
  if (end !== undefined && layers.length === 1)
    regions.push({ start: at, end, kind: isComment ? 'comment' : 'text' })
  return end
}

/** Opens a layer. Called by the steps of {@link shellRegionsOf}. */
function open(scan: ShellScan, kind: ShellLayer['kind'], at: number): void {
  if (scan.layers.length === 1) scan.textStart = at
  scan.layers.push({ kind, parentheses: 0 })
}

/** Reads one sign of commands. Called by {@link shellRegionsOf}. @returns The place after it. */
function stepInCommands(scan: ShellScan, at: number): number {
  const { text, layers } = scan
  const layer = layers.at(-1)!
  const sign = text[at]!
  const end = /[#'$<]/.test(sign) ? passRegion(scan, at) : undefined
  if (end !== undefined) return end
  if (sign === '"') open(scan, 'text', at)
  if (sign === '(') layer.parentheses += 1
  if (sign === ')') {
    // The bracket that ends `$( … )` inside a text.
    if (layer.parentheses === 0 && layers.length > 1) layers.pop()
    else layer.parentheses = Math.max(0, layer.parentheses - 1)
  }
  return at + 1
}

/** Reads one sign of a text in double quotes, or of a variable in it. Called by {@link shellRegionsOf}. @returns The place after it. */
function stepInText(scan: ShellScan, at: number): number {
  const { text, layers, regions } = scan
  const { kind } = layers.at(-1)!
  const next = text.slice(at, at + 2)
  if (next === '$(' || next === '${') {
    open(scan, next === '$(' ? 'commands' : 'variable', at)
    return at + 2
  }
  const isEnd = kind === 'text' ? text[at] === '"' : text[at] === '}'
  if (isEnd) {
    layers.pop()
    if (layers.length === 1)
      regions.push({ start: scan.textStart, end: at + 1, kind: 'text' })
  } else if (text[at] === '"') open(scan, 'text', at)
  return at + 1
}

/**
 * Lists the comments and the texts of a shell script, with everything a text in double quotes holds: `"$(sed "s/a/b/")"` is one text.
 *
 * Why no pattern: a quote inside `$( … )` does not end the text around it, and a pattern that takes it for the end reads every later quote of the script the wrong way round.
 * Called by {@link textRegionsOf} for scripts.
 *
 * @param text - The whole script.
 * @returns The regions in order; `undefined` when a text never closes, so the script was not read right.
 * @example shellRegionsOf('echo "$(cat "a")" # b')?.length // => 2
 */
export function shellRegionsOf(text: string): TextRegion[] | undefined {
  const scan: ShellScan = {
    text,
    layers: [{ kind: 'commands', parentheses: 0 }],
    regions: [],
    textStart: 0,
  }
  let at = 0
  while (at < text.length) {
    if (text[at] === '\\') at += 2
    else if (scan.layers.at(-1)!.kind === 'commands')
      at = stepInCommands(scan, at)
    else at = stepInText(scan, at)
  }
  return scan.layers.length === 1 ? scan.regions : undefined
}
