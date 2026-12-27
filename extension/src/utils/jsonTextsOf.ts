/** A text of a JSON document: where it stands, quotes included, and the names of the properties around it. */
type JsonText = {
  /** The text itself, its escapes read. */
  text: string
  /** Its place in the document. */
  start: number
  end: number
  /** The properties it stands in, the outermost first; a place in a list has no name. */
  names: string[]
  /** Whether it is the name of a property. */
  isName: boolean
}

/** A text of a JSON document, with the colon that makes it a name, or a bracket. */
const TEXT_OR_BRACKET = /("[^"\\]*(?:\\.[^"\\]*)*")(\s*:)?|[{}[\]]/g

/**
 * Lists the texts of a JSON document in their order, names among them.
 *
 * Why it exists: a request's body goes out as it was declared, byte for byte, and only the texts that stand for a value are replaced; written again by `JSON.stringify` it would lose the digits of a large number and one of two equal names. Called by {@link mapRequestPlaces}.
 * @param json - A valid JSON document.
 * @returns Every text with its place.
 * @example jsonTextsOf('{"item":{"id":"a"}}').at(-1) // => { text: 'a', start: 15, end: 18, names: ['item', 'id'], isName: false }
 */
export function jsonTextsOf(json: string): JsonText[] {
  const texts: JsonText[] = []
  // One entry for each open bracket: the property being read there, none in a list.
  const open: (string | undefined)[] = []
  for (const match of json.matchAll(TEXT_OR_BRACKET)) {
    const [token, quoted, colon] = match
    if (quoted === undefined) {
      if (token === '{' || token === '[') open.push(undefined)
      else open.pop()
      continue
    }
    const text = JSON.parse(quoted) as string
    // A name counts from its own place on.
    if (colon !== undefined) open[open.length - 1] = text
    texts.push({
      text,
      start: match.index,
      end: match.index + quoted.length,
      names: open.filter((name) => name !== undefined),
      isName: colon !== undefined,
    })
  }
  return texts
}
