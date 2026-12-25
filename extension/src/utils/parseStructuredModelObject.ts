/** Finds the end of the JSON object that begins at a place; braces inside texts do not count. Called by {@link parseStructuredModelObject}, and by {@link readWikiAnswer} to tell a reply that is an object from one that begins with an example. @returns The place after its last brace; `undefined` when it never closes. @example objectEndAt('{"a":"}"} b', 0) // => 9 */
export function objectEndAt(text: string, start: number): number | undefined {
  const token = /"(?:\\[^]|[^"\\])*"?|[{}]/g
  token.lastIndex = start
  let depth = 0
  for (let found = token.exec(text); found; found = token.exec(text)) {
    if (found[0] === '{') depth++
    if (found[0] === '}' && --depth === 0) return token.lastIndex
  }
  return undefined
}

/**
 * Extracts the one JSON object of a model's reply, also when prose stands around it.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for the reply that chooses files, and by {@link readWikiAnswer} for an answer in the JSON form of earlier builds.
 * @param response - Bounded provider text.
 * @returns The parsed object.
 * @throws When the text holds no complete object, or several.
 * @example parseStructuredModelObject('Found it. {"paths":["db/index.ts"]}') // => { paths: ['db/index.ts'] }
 */
export function parseStructuredModelObject(response: string): unknown {
  try {
    return JSON.parse(response.trim())
  } catch {
    /* Some providers add a short preamble. */
  }
  const objects: unknown[] = []
  let end: number | undefined = 0
  for (
    let start = response.indexOf('{');
    start >= 0;
    start = response.indexOf('{', end)
  ) {
    end = objectEndAt(response, start)
    if (end === undefined) break
    try {
      objects.push(JSON.parse(response.slice(start, end)))
    } catch {
      /* Ignore malformed prose fragments. */
    }
  }
  if (objects.length !== 1 || end === undefined)
    throw new Error('Expected one complete JSON object.')
  return objects[0]
}
