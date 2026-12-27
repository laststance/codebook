import { INSPECTOR_LINE_HOLD_LIMIT_CHARS } from '../constants'

import {
  isNodeInspectorLine,
  mayBeginNodeInspectorLine,
  NODE_INSPECTOR_LINE_FIRST_CHARACTERS,
} from './isNodeInspectorLine'

/** One channel's filter of the inspector's own lines: feed text to `write`, call `end` once at the channel's end. */
type InspectorLineStage = {
  /** Returns the text that is settled now, with every complete inspector line left out with its line end, also one that begins after text of its line that was released already; the end of a line that may still become one waits for the rest of its line. */
  write(text: string): string
  /** The end of the unfinished line that waits, as written. */
  waiting(): string
  /** Releases the end of the unfinished last line it still holds, without the whole inspector line that end may be. */
  end(): string
}

/** A line end and the carriage return before it, if any. */
const LINE_END = /\r?\n$/

/**
 * Gives a line without the carriage return of a `\r\n` line end whose line feed has not arrived, so the line is judged by its text alone; called by {@link createInspectorLineStage} for an unfinished line and for the last line at the channel's end.
 * @param line - An unfinished line, without its line feed.
 * @returns The line without one trailing carriage return.
 * @example withoutCarriageReturn('Debugger attached.\r') // => 'Debugger attached.'
 */
function withoutCarriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

/**
 * Tells whether the end of an unfinished line, from one place on, can still become one of the inspector's own lines ({@link mayBeginNodeInspectorLine}), judged without the carriage return of a `\r\n` line end whose line feed has not arrived; a lone carriage return begins none.
 * Called by {@link createInspectorLineStage}, through {@link firstInspectorLinePlace}, for the unfinished end of each write.
 * @param rest - The line's text from one place to the end of what has arrived.
 * @returns `true` while more text could make an inspector line of it; `false` once it cannot.
 * @example
 * mayStillBecomeInspectorLine('Debugger attached.\r') // => true
 * mayStillBecomeInspectorLine('\r') // => false
 */
function mayStillBecomeInspectorLine(rest: string): boolean {
  const candidate = withoutCarriageReturn(rest)
  return candidate !== '' && mayBeginNodeInspectorLine(candidate)
}

/**
 * Finds the first place in a line's unreleased text from which the rest is, or may still become, one of the inspector's own lines.
 * Why it exists: the inspector writes each of its lines whole, but another writer of the same channel (a worker, a preload, a progress reporter) can leave the line unfinished before it, so an inspector line can begin anywhere in a line and always runs to the line's end.
 * Only the last {@link INSPECTOR_LINE_HOLD_LIMIT_CHARS} characters are searched, and only at a place holding an inspector line's first character ({@link NODE_INSPECTOR_LINE_FIRST_CHARACTERS}): no inspector line is longer, so the place found does not depend on how writes split the text.
 * Called by {@link createInspectorLineStage} for each finished line and for the last line at the channel's end (with {@link isNodeInspectorLine}), and for the unfinished end of each write (with {@link mayStillBecomeInspectorLine}).
 * @param text - The line's text not released yet, without its line end.
 * @param beginsHere - Tells whether the text from one place to its end is, or may still become, an inspector line.
 * @returns The first such place; the text's length when there is none.
 * @example
 * firstInspectorLinePlace('ok Debugger attached.', isNodeInspectorLine) // => 3
 * firstInspectorLinePlace('ok', isNodeInspectorLine) // => 2 (the length: none)
 */
function firstInspectorLinePlace(
  text: string,
  beginsHere: (rest: string) => boolean,
): number {
  // A place before the last characters leaves a rest longer than any inspector line.
  for (
    let place = Math.max(0, text.length - INSPECTOR_LINE_HOLD_LIMIT_CHARS);
    place < text.length;
    place++
  )
    // Only a place holding an inspector line's first character can begin one, so every other place is passed without a look at its rest.
    if (
      NODE_INSPECTOR_LINE_FIRST_CHARACTERS.has(text.charAt(place)) &&
      beginsHere(text.slice(place))
    )
      return place
  return text.length
}

/**
 * Makes the stateful filter that leaves the inspector's own lines ({@link isNodeInspectorLine}: its `Debugger listening on ws://…` address, the help line, `Debugger attached.` and its other notices) out of one output channel, also where a chunk boundary splits one and where one begins after text another writer left on its line without a line feed.
 * Why it exists: the address names the live debugger's endpoint, a connection detail that must stay out of the chat and saved evidence; the attach reads it from the capture's raw announcement instead.
 * An inspector line runs from where it begins to its line's end and is left out with that line end, while the text before it on its line stays. Only the end of a line that can still become an inspector line waits for the rest of that line, at most {@link INSPECTOR_LINE_HOLD_LIMIT_CHARS} characters; any other text is released at once, so output keeps its order around a debugger stop, and nothing is released on a timer.
 * Called by {@link createStreamedOutput} and {@link ArrivalOrderedOutput} for standard error when their caller asks for it ({@link OutputMasks.dropInspectorLines}): the owned test launch ({@link launchNodeTest}).
 * @returns A fresh {@link InspectorLineStage}; one per channel, never shared.
 * @example
 * const stage = createInspectorLineStage()
 * stage.write('Debugger listening on ws://127.0.0.1:52817/0f3c') // => ''
 * stage.write('-9a1d\nexpect(received).toBe(expected)\n') + stage.end() // => 'expect(received).toBe(expected)\n'
 * const afterProgress = createInspectorLineStage()
 * afterProgress.write('loading…') + afterProgress.write('Debugger listening on ws://127.0.0.1:52817/0f3c-9a1d\n done\n') // => 'loading… done\n'
 */
export function createInspectorLineStage(): InspectorLineStage {
  /** The end of the current line that may still become an inspector line, held for the rest of the line; the line's text before it is released already. */
  let held = ''
  /** Reads one piece of the output, the rest of the current line with its line feed (`endsLine`) or the unfinished end of a write, and returns what is settled. */
  const readPiece = (piece: string, endsLine: boolean): string => {
    const text = held + piece
    held = ''
    // A finished line loses the inspector line it ends with, and that line end; the text before it is the program's own.
    if (endsLine) {
      const line = text.replace(LINE_END, '')
      const place = firstInspectorLinePlace(line, isNodeInspectorLine)
      return place === line.length ? text : line.slice(0, place)
    }
    // An unfinished line is released up to where an inspector line may still begin; that end waits for the rest of the line.
    const place = firstInspectorLinePlace(text, mayStillBecomeInspectorLine)
    held = text.slice(place)
    return text.slice(0, place)
  }
  return {
    write(text: string): string {
      let settled = ''
      let cursor = 0
      // Each pass reads one piece: up to and with the next line feed, or the rest of the text.
      while (cursor < text.length) {
        const lineFeed = text.indexOf('\n', cursor)
        const pieceEnd = lineFeed === -1 ? text.length : lineFeed + 1
        settled += readPiece(text.slice(cursor, pieceEnd), lineFeed !== -1)
        cursor = pieceEnd
      }
      return settled
    },
    waiting: () => held,
    end(): string {
      const line = held
      held = ''
      // A last line without its line feed loses a whole inspector line it ends with too.
      const unfinished = withoutCarriageReturn(line)
      const place = firstInspectorLinePlace(unfinished, isNodeInspectorLine)
      return place === unfinished.length ? line : line.slice(0, place)
    },
  }
}
