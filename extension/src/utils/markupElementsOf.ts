import type { OneBasedLine } from '../domainTypes'

import { lineStartsOf } from './maskedSource'
import { lineAt } from './sourcePlaces'

/** An element of a template: `<Table :rows="rows" />`. */
export type MarkupElement = {
  /** Its name as written, `book-cover` too. */
  name: string
  /** The line its tag begins on, counted from 1. */
  line: OneBasedLine
  /** The element it stands in. */
  around: MarkupElement | undefined
  /** The names given to it, each with its line: `rows` of `:rows`, `rows` of `{rows}`. A directive such as `v-if` gives nothing. */
  given: { name: string; line: OneBasedLine }[]
  /** Whether it is given more in `{...props}` or `v-bind="props"`. */
  hasSpread: boolean
}

/** What draws nothing: comments, also those of a script that stand alone in braces, the scripts and the styles of a component. */
const NOT_DRAWN =
  /<!--[^]*?(?:-->|$)|\{\s*\/\*[^]*?\*\/\s*\}|<(script|style)\b[^>]*>[^]*?(?:<\/\1\s*>|$)/gi
/** The one part of a Vue file that draws; beside it stand blocks of a project's own, such as `<docs>` and `<i18n>`. */
const VUE_TEMPLATE = /<template\b(?:[^]*<\/template\s*>|[^]*$)/i
/** The code before the template of an Astro file. */
const FRONTMATTER = /^\s*---[^]*?\n---/
/** The beginning or the end tag of an element. */
const TAG = /<(\/?)([A-Za-z][\w.:-]*)/y
/** The name of an attribute, up to what gives it its value. */
const ATTRIBUTE = /[^\s=>/{}"'`]+/y
/** The sign that gives an attribute its value, with the blanks and line ends a template may write around it. */
const ASSIGNMENT = /\s*=\s*/y
/** What stands before the name of a value that is given: `:rows`, `v-bind:rows`, `bind:value`, `@pick`, `on:pick`. */
const GIVING_SIGN = /^(?::|v-bind:|bind:|@|v-on:|on:)/
/** What an attribute can say that gives an element nothing: `v-if`, `#default`, `class:open`, `use:tooltip`, `client:load`. */
const DIRECTIVE =
  /^(?:v-|#|(?:class|style|use|let|slot|transition|in|out|animate|client|is|set):)/

/** Blanks a stretch of a text, its line ends kept. Called by {@link templateOf}. @example blanked('a\nb') // => ' \n ' */
const blanked = (text: string): string => text.replace(/[^\n]/g, ' ')

/**
 * Leaves of a component what draws, at its places, and blanks the rest: scripts, styles, comments, and the blocks of a Vue file beside its template.
 * Called by {@link markupElementsOf} for its elements, and by {@link createDrawnCheck} for a line a figure says something is drawn on.
 * @param text - The whole file.
 * @param path - Its path, whose extension tells the kind of component.
 * @returns The text, as long as the file and with its lines.
 * @example templateOf('<style>\nb {}\n</style>\n<b>One</b>', 'src/Row.svelte') // => '       \n    \n        \n<b>One</b>'
 */
export function templateOf(text: string, path: string): string {
  const drawn = (
    /\.astro$/i.test(path) ? text.replace(FRONTMATTER, blanked) : text
  ).replace(NOT_DRAWN, blanked)
  const template = /\.vue$/i.test(path) ? VUE_TEMPLATE.exec(drawn) : null
  if (!template) return drawn
  const end = template.index + template[0].length
  return `${blanked(drawn.slice(0, template.index))}${template[0]}${blanked(drawn.slice(end))}`
}

/** Reads the template of one component. Called by {@link markupElementsOf}. */
class MarkupReader {
  readonly elements: MarkupElement[] = []
  /** The elements that have begun and not ended, each with the braces that are open in it. */
  private readonly open: {
    element: MarkupElement | undefined
    braces: number
  }[] = [{ element: undefined, braces: 0 }]
  /** How many elements of a name are open, so an end tag that nothing opened does not walk through all of them. */
  private readonly openCounts = new Map<string, number>()
  private at = 0
  private readonly lineStarts: readonly number[]

  constructor(private readonly text: string) {
    this.lineStarts = lineStartsOf(text)
  }

  read(): MarkupElement[] {
    while (this.at < this.text.length) this.step()
    return this.elements
  }

  private step(): void {
    const sign = this.text[this.at]
    const here = this.open.at(-1)!
    if (sign === '<') {
      this.readTag()
      return
    }
    if (sign === '{') here.braces += 1
    if (sign === '}') here.braces = Math.max(0, here.braces - 1)
    // Quotes hold a text only in code; in the words of a page they are signs like any other.
    this.at = here.braces > 0 ? this.behindText(this.at) : this.at + 1
  }

  /** The place behind a text in quotes that begins here and ends on its line; the next place where none does. */
  private behindText(from: number): number {
    const quote = this.text[from]
    if (quote !== '"' && quote !== "'" && quote !== '`') return from + 1
    const end = this.text.indexOf(quote, from + 1)
    const lineEnd = this.text.indexOf('\n', from)
    const isOpen =
      end === -1 || (quote !== '`' && lineEnd !== -1 && lineEnd < end)
    return isOpen ? from + 1 : end + 1
  }

  private readTag(): void {
    TAG.lastIndex = this.at
    const found = TAG.exec(this.text)
    if (!found) {
      this.at += 1
      return
    }
    const [whole, end, name = ''] = found
    const line = this.lineOf(this.at)
    this.at += whole.length
    if (end) {
      this.close(name)
      return
    }
    const element: MarkupElement = {
      name,
      line,
      around: this.open.at(-1)?.element,
      given: [],
      hasSpread: false,
    }
    this.elements.push(element)
    if (this.readAttributes(element)) return
    this.open.push({ element, braces: 0 })
    this.count(name, 1)
  }

  private count(name: string, step: number): void {
    this.openCounts.set(name, (this.openCounts.get(name) ?? 0) + step)
  }

  private lineOf(place: number): number {
    return lineAt(this.lineStarts, place) + 1
  }

  /** Ends the nearest open element of a name and all that is open in it; an end tag nothing opened ends nothing. */
  private close(name: string): void {
    if (!this.openCounts.get(name)) return
    let last: string | undefined
    while (last !== name) {
      last = this.open.pop()?.element?.name
      this.count(last ?? name, -1)
    }
  }

  /** Reads what is given to an element up to the end of its tag. @returns Whether the tag ends the element (`/>`). */
  private readAttributes(element: MarkupElement): boolean {
    while (this.at < this.text.length) {
      const sign = this.text[this.at]
      if (sign === '>') {
        this.at += 1
        return this.text[this.at - 2] === '/'
      }
      if (sign === '{') this.readBraces(element)
      else this.readAttribute(element)
    }
    return false
  }

  /** Reads `{rows}` and `{...props}` between the attributes. */
  private readBraces(element: MarkupElement): void {
    const from = this.at
    this.at = this.behindBraces(from)
    const inner = this.text.slice(from + 1, this.at - 1).trim()
    if (inner.startsWith('...')) element.hasSpread = true
    else if (/^[\w$]+$/.test(inner))
      element.given.push({ name: inner, line: this.lineOf(from) })
  }

  /** The place behind the braces that begin here. */
  private behindBraces(from: number): number {
    let depth = 0
    let at = from
    while (at < this.text.length) {
      const sign = this.text[at]
      if (sign === '{') depth += 1
      if (sign === '}') depth -= 1
      at = this.behindText(at)
      if (depth === 0) return at
    }
    return at
  }

  private readAttribute(element: MarkupElement): void {
    ATTRIBUTE.lastIndex = this.at
    const name = ATTRIBUTE.exec(this.text)?.[0]
    if (name === undefined) {
      // A text in quotes is a value and no name, wherever it stands in a tag.
      const isText = /["'`]/.test(this.text[this.at]!)
      this.at = isText ? this.behindValue(this.at) : this.at + 1
      return
    }
    const line = this.lineOf(this.at)
    this.at += name.length
    if (name === 'v-bind') element.hasSpread = true
    const plain = name.replace(GIVING_SIGN, '')
    const isGiven = plain !== name || !DIRECTIVE.test(name)
    // `:rows.sync` and `@pick.once` say more behind the name.
    const given = plain.split('.')[0]
    if (isGiven && given) element.given.push({ name: given, line })
    ASSIGNMENT.lastIndex = this.at
    if (ASSIGNMENT.test(this.text))
      this.at = this.behindValue(ASSIGNMENT.lastIndex)
  }

  /** The place behind the value of an attribute: in quotes, in braces, or a bare word, which is no name of anything. */
  private behindValue(from: number): number {
    const sign = this.text[from]
    if (sign === '{') return this.behindBraces(from)
    if (sign === '"' || sign === "'" || sign === '`') {
      const end = this.text.indexOf(sign, from + 1)
      return end === -1 ? this.text.length : end + 1
    }
    const bare = /[^\s>]*/y
    bare.lastIndex = from
    bare.test(this.text)
    return Math.max(from, bare.lastIndex)
  }
}

/**
 * Lists the elements the template of a `.vue`, `.svelte` or `.astro` file draws, with what stands around each and what it is given.
 *
 * Why: a Component Tree says which component draws which, and which props go to it; in these files both stand in the markup, which no parser of scripts reads.
 * Comments, scripts and styles draw nothing, and quotes in the words of a page end nothing. It walks the text once.
 * Called by {@link readFigureSource} when a figure asks for it.
 *
 * @param text - The whole file.
 * @param path - Its path, whose extension tells whether code stands before the template.
 * @returns The elements in the order of their tags, those of the page (`div`) too.
 * @example
 * markupElementsOf('<template>\n  <Row :row="row" />\n</template>', 'src/Table.vue')[1]
 * // => { name: 'Row', line: 2, around: <template>, given: [{ name: 'row', line: 2 }], hasSpread: false }
 */
export function markupElementsOf(text: string, path: string): MarkupElement[] {
  return new MarkupReader(templateOf(text, path)).read()
}
