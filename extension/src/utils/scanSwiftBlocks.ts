/** One `{ … }` of a Swift source, by offsets. */
export type SwiftBlock = {
  /** Its opening brace. */
  open: number
  /** Right after its closing brace. */
  close: number
  /** The `(` of the call it is the trailing closure of; its opening brace for any other block. */
  call: number
  /** The block around it. */
  parent?: SwiftBlock
}

/** What {@link scanSwiftBlocks} reads of a source. */
export type SwiftBlocks = {
  /** In the order they open. */
  blocks: SwiftBlock[]
  /** Where each string's text begins and ends. */
  strings: Array<{ start: number; end: number }>
  /** Whether every bracket found its partner; if not, the scan lost its way and nothing should be concluded from it. */
  isBalanced: boolean
}

const PARTNERS: Readonly<Record<string, string>> = {
  ')': '(',
  ']': '[',
  '}': '{',
}
/** What stands before a `/` that begins a regular expression and no division. */
const BEFORE_REGEX = /(?:^|[(,=:[{!&|;?]|\breturn|\bin|\bcase)\s*$/
/** A regular expression on one line: no space right after its first slash. */
const REGEX_LITERAL = /^\/(?![\s/*])(?:\\.|[^\\/\n])+\//
/** A string's opening, with the signs of a raw one. */
const STRING_OPENING = /^(#*)("""|")/
/** A regular expression between number signs. */
const RAW_REGEX_LITERAL = /^(#+)\/[\s\S]*?\/\1/

/** Reads one Swift source from its start; {@link scanSwiftBlocks} makes one for each. */
class SwiftScanner {
  readonly result: SwiftBlocks = { blocks: [], strings: [], isBalanced: true }
  private at = 0
  private block?: SwiftBlock
  /** The last `( … )` that closed. */
  private lastCall = { open: 0, end: 0 }

  constructor(private readonly text: string) {}

  /**
   * Reads code up to the bracket that closes it, or to the end of the file.
   * @param opened - The bracket this code stands in; the file itself has none.
   */
  readCode(opened?: string): void {
    while (this.at < this.text.length) {
      if (this.skipComment() || this.skipString() || this.skipRegex()) continue
      const sign = this.text.charAt(this.at)
      this.at += 1
      if (sign in PARTNERS) {
        if (PARTNERS[sign] !== opened) this.result.isBalanced = false
        // A closing sign with nothing open ends nothing.
        if (opened !== undefined) return
      } else this.readOpening(sign, this.at - 1)
    }
    if (opened !== undefined) this.result.isBalanced = false
  }

  /** Reads what stands between a bracket and its partner; any other sign is passed. */
  private readOpening(sign: string, start: number): void {
    if (sign === '{') this.readBlock(start)
    else if (sign === '[') this.readCode(sign)
    else if (sign === '(') {
      this.readCode(sign)
      this.lastCall = { open: start, end: this.at }
    }
  }

  private readBlock(open: number): void {
    const { block: parent } = this
    const { lastCall } = this
    const isTrailing =
      lastCall.end > 0 && this.text.slice(lastCall.end, open).trim() === ''
    const block: SwiftBlock = {
      open,
      close: this.text.length,
      call: isTrailing ? lastCall.open : open,
      parent,
    }
    this.result.blocks.push(block)
    this.block = block
    this.readCode('{')
    block.close = this.at
    this.block = parent
  }

  /** Passes a comment; one between `/*` and its end can hold others. */
  private skipComment(): boolean {
    if (this.text.startsWith('//', this.at)) {
      const end = this.text.indexOf('\n', this.at)
      this.at = end === -1 ? this.text.length : end
      return true
    }
    if (!this.text.startsWith('/*', this.at)) return false
    let depth = 0
    do {
      if (this.text.startsWith('/*', this.at)) depth += 1
      else if (this.text.startsWith('*/', this.at)) depth -= 1
      else {
        this.at += 1
        continue
      }
      this.at += 2
    } while (depth > 0 && this.at < this.text.length)
    return true
  }

  /** Passes a string with the code its `\(…)` hold. */
  private skipString(): boolean {
    const opening = STRING_OPENING.exec(this.text.slice(this.at, this.at + 64))
    if (!opening) return false
    const [all, signs = '', quote = ''] = opening
    this.at += all.length
    const start = this.at
    const escape = `\\${signs}`
    while (this.at < this.text.length) {
      if (this.text.startsWith(quote + signs, this.at)) break
      // A string of one line that never ends is no string: the rest is read as code.
      if (quote === '"' && this.text.charAt(this.at) === '\n') {
        this.result.isBalanced = false
        break
      }
      if (this.text.startsWith(`${escape}(`, this.at)) {
        this.at += escape.length + 1
        this.readCode('(')
      } else if (this.text.startsWith(escape, this.at))
        this.at += escape.length + 1
      else this.at += 1
    }
    this.result.strings.push({ start, end: this.at })
    this.at += quote.length + signs.length
    return true
  }

  private skipRegex(): boolean {
    const sign = this.text.charAt(this.at)
    if (sign !== '/' && sign !== '#') return false
    const rest = this.text.slice(this.at, this.at + 2_000)
    const isPlain =
      sign === '/' &&
      BEFORE_REGEX.test(this.text.slice(Math.max(0, this.at - 40), this.at))
    const literal = (isPlain ? REGEX_LITERAL : RAW_REGEX_LITERAL).exec(rest)
    if (!literal) return false
    this.at += literal[0].length
    return true
  }
}

/**
 * Finds the `{ … }` blocks and the strings of a Swift source; braces in strings, comments and regular expressions do not count.
 *
 * Why it exists: which test a line belongs to is a question of the block around it, which no line-based rule can answer.
 * Called by {@link swiftTestNameProblem}.
 * @param text - The source.
 * @returns The blocks, the strings, and whether the scan can be trusted.
 * @example scanSwiftBlocks('run("P1") { go() }').blocks // => [{ open: 10, close: 18, call: 3, parent: undefined }]
 */
export function scanSwiftBlocks(text: string): SwiftBlocks {
  const scanner = new SwiftScanner(text)
  scanner.readCode()
  return scanner.result
}
