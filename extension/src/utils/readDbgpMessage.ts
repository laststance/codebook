/** One element of a DBGp message. */
export type DbgpElement = {
  name: string
  attributes: Readonly<Record<string, string>>
  children: DbgpElement[]
  /** Its own text and CDATA, without that of its children. */
  text: string
}

/** The five names XML itself knows. */
const NAMED_CHARACTERS: ReadonlyMap<string, string> = new Map([
  ['lt', '<'],
  ['gt', '>'],
  ['amp', '&'],
  ['quot', '"'],
  ['apos', "'"],
])
/** A character reference, or an `&` that begins none. */
const REFERENCE = /&(?:#x([\da-f]+);|#(\d+);|(\w+);)?/gi
const LAST_CODE_POINT = 0x10_ff_ff
const CDATA_START = '<![CDATA['
const CDATA_END = ']]>'
/** A start, end or empty tag from the reading position on; Xdebug writes every attribute in double quotes. */
const TAG = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*"[^"<]*")*)\s*(\/?)>/y
const ATTRIBUTE = /([\w:.-]+)\s*=\s*"([^"]*)"/g
/** The first line of a message. */
const DECLARATION = /^\s*<\?xml [^<>]*\?>/

/** Gives the character one reference stands for. @throws For one XML does not know without a DTD. */
function characterOf(
  reference: string,
  hexadecimal: string | undefined,
  decimal: string | undefined,
  name: string | undefined,
): string {
  const code = hexadecimal ? Number.parseInt(hexadecimal, 16) : Number(decimal)
  // PHP names an anonymous class with a NUL byte, which XML itself would not take.
  const character =
    code <= LAST_CODE_POINT
      ? String.fromCodePoint(code)
      : NAMED_CHARACTERS.get(name ?? '')
  if (character === undefined)
    throw new Error(`A DBGp message holds the reference "${reference}".`)
  return character
}

/** Reads the character references of a text. */
function decodeReferences(text: string): string {
  return text.replaceAll(REFERENCE, characterOf)
}

/** Follows one message from its first to its last character. */
class DbgpMessageReader {
  /** Stands above the message's one element. */
  private readonly root: DbgpElement = {
    name: '',
    attributes: {},
    children: [],
    text: '',
  }
  private readonly open: DbgpElement[] = [this.root]
  private at: number

  constructor(private readonly xml: string) {
    this.at = DECLARATION.exec(xml)?.[0].length ?? 0
  }

  read(): DbgpElement {
    while (this.at < this.xml.length) this.readPart()
    const [message, second] = this.root.children
    if (!message || second || this.open.length > 1 || this.root.text.trim())
      throw new Error('A DBGp message is not one whole element.')
    return message
  }

  private get innermost(): DbgpElement {
    return this.open.at(-1) ?? this.root
  }

  private readPart(): void {
    if (this.xml.startsWith(CDATA_START, this.at)) this.readCdata()
    else if (this.xml[this.at] === '<') this.readTag()
    else this.readText()
  }

  private readCdata(): void {
    const start = this.at + CDATA_START.length
    const end = this.xml.indexOf(CDATA_END, start)
    if (end === -1) throw new Error('A DBGp message ends inside CDATA.')
    this.innermost.text += this.xml.slice(start, end)
    this.at = end + CDATA_END.length
  }

  private readText(): void {
    const next = this.xml.indexOf('<', this.at)
    const end = next === -1 ? this.xml.length : next
    this.innermost.text += decodeReferences(this.xml.slice(this.at, end))
    this.at = end
  }

  private readTag(): void {
    TAG.lastIndex = this.at
    const tag = TAG.exec(this.xml)
    if (!tag) throw new Error('A DBGp message holds markup Codebook refuses.')
    this.at = TAG.lastIndex
    const [, closes, name = '', attributes = '', isEmpty] = tag
    if (closes) this.close(name)
    else this.start(name, attributes, Boolean(isEmpty))
  }

  private start(name: string, attributes: string, isEmpty: boolean): void {
    const element: DbgpElement = {
      name,
      attributes: Object.fromEntries(
        [...attributes.matchAll(ATTRIBUTE)].map(([, key = '', value = '']) => [
          key,
          decodeReferences(value),
        ]),
      ),
      children: [],
      text: '',
    }
    this.innermost.children.push(element)
    if (!isEmpty) this.open.push(element)
  }

  private close(name: string): void {
    if (this.open.length === 1 || this.innermost.name !== name)
      throw new Error(`A DBGp message closes "${name}", which is not open.`)
    this.open.pop()
  }
}

/**
 * Reads the XML of one DBGp message: elements, attributes, text and CDATA; no DTD, and no reference beyond XML's own five and numbers.
 *
 * Why it exists: Xdebug answers in XML, and what cannot be read has to end the connection instead of being guessed at.
 * Called by {@link DbgpConnection} for each message of the stream.
 * @param xml - The message, without its length and its NUL bytes.
 * @returns Its one element.
 * @throws When it is no whole element, or holds a DTD or an unknown reference.
 * @example readDbgpMessage('<response command="run" status="stopping"/>').attributes.status // => 'stopping'
 */
export function readDbgpMessage(xml: string): DbgpElement {
  return new DbgpMessageReader(xml).read()
}
