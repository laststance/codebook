import {
  SWIFT_FUNCTION_NAME_GAP_CHARS,
  SWIFT_REGEX_CONTEXT_CHARS,
  SWIFT_REGEX_LITERAL_CHARS,
  SWIFT_STRING_OPENING_CHARS,
} from '../constants'

/** One `{ … }` of a Swift source, by offsets. */
export type SwiftBlock = {
  /** Its opening brace. */
  open: number
  /** Right after its closing brace. */
  close: number
  /** The `(` of the call it is the trailing closure of; its opening brace for any other block. */
  call: number
  /** The bracket that holds the arguments a closure is given with: of the call it trails, or the `(` or `[` it stands in. */
  list?: number
  /** The block around it. */
  parent?: SwiftBlock
  /** Whether it is the body of an `if`, a loop or another statement of control flow, or stands in its condition: what is written before it is asked, not named. */
  isControlFlow: boolean
  /** Where the name of the function begins it is the body of. */
  functionName?: number
}

/** A string of a Swift source: where its text begins and ends, and the bracket or brace it stands in directly. */
export type SwiftString = { start: number; end: number; list?: number }

/** What {@link scanSwiftBlocks} reads of a source. */
export type SwiftBlocks = {
  /** In the order they open. */
  blocks: SwiftBlock[]
  strings: SwiftString[]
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
/** A word; read from where it begins. */
const WORD = /[\p{L}_][\p{L}\p{N}_]*/uy
/** What before a word makes it a member's name, a compiler's directive or a name in backticks, and no keyword. */
const NO_KEYWORD_AFTER = /[.#@`$\\]/
/** The keywords whose statement ends in a block that runs under a condition, again, or later. */
const CONTROL_FLOW: ReadonlySet<string> = new Set([
  'if',
  'else',
  'guard',
  'while',
  'for',
  'repeat',
  'switch',
  'do',
  'catch',
  'defer',
])
/** A regular expression between number signs. */
const RAW_REGEX_LITERAL = /^(#+)\/[\s\S]*?\/\1/

/** Reads one Swift source from its start; {@link scanSwiftBlocks} makes one for each. */
class SwiftScanner {
  readonly result: SwiftBlocks = { blocks: [], strings: [], isBalanced: true }
  private at = 0
  private block?: SwiftBlock
  /** The innermost bracket or brace that is open. */
  private list?: number
  /** The last `( … )` that closed. */
  private lastCall = { open: 0, end: 0 }
  /** What the statement being read began as, until its block opens. */
  private statement: { keyword?: string; functionName?: number } = {}
  /** Whether the block that closed last was a `repeat`'s: the `while` after it opens none. */
  private isAfterRepeat = false

  constructor(private readonly text: string) {}

  /**
   * Reads code up to the bracket that closes it, or to the end of the file.
   * @param opened - The bracket this code stands in; the file itself has none.
   */
  readCode(opened?: string): void {
    while (this.at < this.text.length) {
      if (this.readToken()) continue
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

  /** Reads whatever is more than one sign; brackets and signs are left to {@link SwiftScanner.readCode}. */
  private readToken(): boolean {
    return (
      this.skipComment() ||
      this.skipString() ||
      this.skipRegex() ||
      this.readWord()
    )
  }

  /** Reads what stands between a bracket and its partner; any other sign is passed. */
  private readOpening(sign: string, start: number): void {
    if (!['{', '[', '('].includes(sign)) return
    const { list } = this
    this.list = start
    if (sign === '{') this.readBlock(start, list)
    else this.readCode(sign)
    this.list = list
    if (sign === '(') this.lastCall = { open: start, end: this.at }
  }

  private readBlock(open: number, list: number | undefined): void {
    const { block: parent, lastCall, statement } = this
    const isTrailing =
      lastCall.end > 0 && this.text.slice(lastCall.end, open).trim() === ''
    const isInBrackets = list !== parent?.open
    const block: SwiftBlock = {
      open,
      close: this.text.length,
      call: isTrailing ? lastCall.open : open,
      ...(isTrailing ? { list: lastCall.open } : isInBrackets ? { list } : {}),
      parent,
      isControlFlow: statement.keyword !== undefined,
      ...(statement.functionName === undefined || isInBrackets
        ? {}
        : { functionName: statement.functionName }),
    }
    this.result.blocks.push(block)
    this.block = block
    this.statement = {}
    this.readCode('{')
    block.close = this.at
    this.block = parent
    // A closure among arguments leaves its statement open; any other block ends it.
    this.statement = isInBrackets ? statement : {}
    this.isAfterRepeat = !isInBrackets && statement.keyword === 'repeat'
  }

  /** Reads a word, and notes a keyword that says what the next block of the statement is. One among arguments (`for:`) is a label. */
  private readWord(): boolean {
    WORD.lastIndex = this.at
    const word = WORD.exec(this.text)?.[0]
    if (word === undefined) return false
    const start = this.at
    this.at += word.length
    const isKeyword =
      this.list === this.block?.open &&
      !NO_KEYWORD_AFTER.test(this.text.charAt(start - 1))
    if (isKeyword) this.noteKeyword(word)
    this.isAfterRepeat = false
    return true
  }

  private noteKeyword(word: string): void {
    if (word === 'func') {
      const gap = /^\s*/.exec(
        this.text.slice(this.at, this.at + SWIFT_FUNCTION_NAME_GAP_CHARS),
      )
      this.statement = { functionName: this.at + (gap?.[0].length ?? 0) }
    } else if (CONTROL_FLOW.has(word) && !this.isAfterRepeat)
      this.statement = { keyword: word }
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
    const opening = STRING_OPENING.exec(
      this.text.slice(this.at, this.at + SWIFT_STRING_OPENING_CHARS),
    )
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
        this.at += escape.length
        this.readInterpolation()
      } else if (this.text.startsWith(escape, this.at))
        this.at += escape.length + 1
      else this.at += 1
    }
    this.result.strings.push({
      start,
      end: this.at,
      ...(this.list === undefined ? {} : { list: this.list }),
    })
    this.at += quote.length + signs.length
    return true
  }

  /** Reads the `(…)` of a string: its code belongs to the string, not to the statement around it. */
  private readInterpolation(): void {
    const { list, statement } = this
    this.list = this.at
    this.at += 1
    this.readCode('(')
    this.list = list
    this.statement = statement
  }

  private skipRegex(): boolean {
    const sign = this.text.charAt(this.at)
    if (sign !== '/' && sign !== '#') return false
    const rest = this.text.slice(this.at, this.at + SWIFT_REGEX_LITERAL_CHARS)
    const isPlain =
      sign === '/' &&
      BEFORE_REGEX.test(
        this.text.slice(
          Math.max(0, this.at - SWIFT_REGEX_CONTEXT_CHARS),
          this.at,
        ),
      )
    const literal = (isPlain ? REGEX_LITERAL : RAW_REGEX_LITERAL).exec(rest)
    if (!literal) return false
    this.at += literal[0].length
    return true
  }
}

/**
 * Finds the `{ … }` blocks and the strings of a Swift source, and what opens each block; braces in strings, comments and regular expressions do not count.
 *
 * Why it exists: which test a line belongs to is a question of the block around it, which no line-based rule can answer.
 * Called by {@link swiftTestNameProblem}.
 * @param text - The source.
 * @returns The blocks, the strings, and whether the scan can be trusted.
 * @example scanSwiftBlocks('run("P1") { go() }').blocks // => [{ open: 10, close: 18, call: 3, list: 3, parent: undefined, isControlFlow: false }]
 */
export function scanSwiftBlocks(text: string): SwiftBlocks {
  const scanner = new SwiftScanner(text)
  scanner.readCode()
  return scanner.result
}
