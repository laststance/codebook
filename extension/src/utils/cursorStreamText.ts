import { StringDecoder } from 'node:string_decoder'

import {
  WIKI_ANSWER_LIMIT_CHARS,
  WIKI_CURSOR_STREAM_LINE_LIMIT_BYTES,
} from '../constants'

/** One line of the Cursor CLI's event stream, as far as an answer needs it. */
type CursorStreamEvent = {
  type?: unknown
  subtype?: unknown
  is_error?: unknown
  result?: unknown
  message?: { content?: { type?: unknown; text?: unknown }[] }
  timestamp_ms?: unknown
  model_call_id?: unknown
}

/** Reads the event stream of one request to the Cursor CLI. */
type CursorStreamReader = {
  /** Takes the next bytes. @throws When one line or the answer grows past its limit. */
  push(bytes: Buffer): void
  /** Ends the reading. @returns The whole text of the answer. @throws When the run wrote no result, or a failed or empty one. */
  end(): string
}

/** Reads a line of the stream; a line that is no event is none, such as a warning the CLI prints. Called by {@link createCursorStreamReader}. @example eventOf('{"type":"thinking"}') // => { type: 'thinking' } */
function eventOf(line: string): CursorStreamEvent | undefined {
  try {
    const event: unknown = JSON.parse(line)
    return typeof event === 'object' && event !== null ? event : undefined
  } catch {
    return undefined
  }
}

/** Reads the chunk of text an event carries. A line without a time or with the name of a model call holds a whole message, whose chunks came before; a whole message can also look like a chunk, which {@link createCursorStreamReader} tells by its place. Called by {@link createCursorStreamReader}. @example chunkOf({ type: 'assistant', timestamp_ms: 1, message: { content: [{ type: 'text', text: 'It' }] } }) // => 'It' */
function chunkOf(event: CursorStreamEvent): string {
  if (
    event.type !== 'assistant' ||
    event.timestamp_ms === undefined ||
    event.model_call_id !== undefined
  )
    return ''
  const content = event.message?.content
  if (!Array.isArray(content)) return ''
  return content
    .map(({ text }) => (typeof text === 'string' ? text : ''))
    .join('')
}

/** Reads the final text out of the event that ends a run. Called by {@link createCursorStreamReader}. @throws When the run failed, or its answer is empty or too long. @example finalTextOf({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) // => 'ok' */
function finalTextOf(event: CursorStreamEvent | undefined): string {
  if (
    event?.subtype !== 'success' ||
    event.is_error !== false ||
    typeof event.result !== 'string'
  )
    throw new Error(
      'Cursor Agent could not answer this Wiki question. Check its sign-in and retry.',
    )
  if (!event.result.trim() || event.result.length > WIKI_ANSWER_LIMIT_CHARS)
    throw new Error(
      'Cursor Agent returned an empty or oversized Wiki answer. Ask again with a narrower question.',
    )
  return event.result
}

/** A citation, or the beginning of an object: a text that holds one is no plan but an answer, or the reply that chooses files. */
const ANSWER_SIGN = /\[\[[ \t]*S\d+:\d|\{\s*"/

/** What the model wrote up to a tool call, and whether that was only what it is about to do. */
type WrittenPart = { text: string; isPlan: boolean }

/**
 * Takes the plans out of the CLI's final text, which holds every part of the answer one after the other.
 *
 * Why the last part is compared: after a retry the final text can hold the last attempt alone, which may begin with the same words as a plan before it.
 * Called by {@link createCursorStreamReader} at the end of a run.
 * @param whole - The final text.
 * @param parts - The parts before each tool call, in order.
 * @param last - What was written after the last tool call.
 * @returns The text without the plans; the text as it is unless it holds all the parts and then the end of the last one.
 * @example withoutPlans('I check the file.Five rows.', [{ text: 'I check the file.', isPlan: true }], 'Five rows.') // => 'Five rows.'
 */
function withoutPlans(
  whole: string,
  parts: readonly WrittenPart[],
  last: string,
): string {
  const written = last.trim()
  // The final text is the last attempt alone.
  if (written.endsWith(whole.trim())) return whole
  const kept: string[] = []
  let rest = whole
  for (const { text, isPlan } of parts) {
    const part = text.trim()
    const start = rest.length - rest.trimStart().length
    if (!rest.startsWith(part, start)) return whole
    if (!isPlan) kept.push(rest.slice(0, start + part.length))
    rest = rest.slice(start + part.length)
  }
  const isTheLastPart = rest.trim() !== '' && written.endsWith(rest.trim())
  return isTheLastPart ? kept.join('') + rest : whole
}

/**
 * Reads the event stream of the Cursor CLI (`--output-format stream-json --stream-partial-output`) line by line.
 *
 * Why line by line: the stream repeats the whole request in its `user` line and carries the model's reasoning, so a limit on all of it would end every run. Why the last line decides: a message can stand in the stream twice, in its chunks and whole, and the result holds it once. The page must not show it twice meanwhile either: before the model goes on to something else the CLI writes the finished part once more, in a line that looks like a chunk. Why a text before a tool call can go: a question is answered without tools, so a call is always denied, and what stands before it without a citation is what the model was about to do.
 * Called by {@link requestCursorWikiText} for each request.
 *
 * @param onText - Takes the whole text so far, each time a chunk of it came.
 * @returns The reader.
 * @example
 * const reader = createCursorStreamReader((text) => show(text))
 * child.stdout.on('data', (bytes) => reader.push(bytes))
 */
export function createCursorStreamReader(
  onText: (text: string) => void,
): CursorStreamReader {
  const decoder = new StringDecoder('utf8')
  let unfinished = ''
  /** The parts before the tool calls so far. */
  const parts: WrittenPart[] = []
  /** What of them belongs to the answer. */
  let kept = ''
  /** The text since the last tool call. */
  let current = ''
  let result: CursorStreamEvent | undefined
  /** The text since the last line of another type. */
  let part = ''
  /** A line that holds exactly the part so far: the part once more, when no other text follows it, else a repeated word. */
  let repeated = ''
  const add = (chunk: string): void => {
    current += chunk
    part += chunk
    if (kept.length + current.length > WIKI_ANSWER_LIMIT_CHARS)
      throw new Error(
        'Cursor Agent exceeded the Wiki response limit. Ask a narrower question.',
      )
    onText(kept + current)
  }
  /** Ends the part before a tool call, and takes it back when it was a plan. */
  const endPart = (): void => {
    if (!current) return
    const isPlan = !ANSWER_SIGN.test(current)
    parts.push({ text: current, isPlan })
    if (!isPlan) kept += current
    current = ''
    if (isPlan) onText(kept)
  }
  const read = (line: string): void => {
    const event = eventOf(line)
    if (!event) return
    if (event.type === 'result') result = event
    if (event.type !== 'assistant') {
      // The model went on to something else, so what stood there twice was the finished part.
      part = ''
      repeated = ''
      if (event.type === 'tool_call') endPart()
      return
    }
    const chunk = chunkOf(event)
    if (!chunk) return
    if (repeated) add(repeated)
    repeated = chunk === part ? chunk : ''
    if (!repeated) add(chunk)
  }
  return {
    push(bytes): void {
      const lines = (unfinished + decoder.write(bytes)).split('\n')
      unfinished = lines.pop() ?? ''
      const isAnyTooLong = [...lines, unfinished].some(
        (line) => Buffer.byteLength(line) > WIKI_CURSOR_STREAM_LINE_LIMIT_BYTES,
      )
      if (isAnyTooLong)
        throw new Error(
          'Cursor Agent exceeded the Wiki response limit. Ask a narrower question.',
        )
      for (const line of lines) read(line)
    },
    end(): string {
      read(unfinished + decoder.end())
      return withoutPlans(finalTextOf(result), parts, current)
    },
  }
}
