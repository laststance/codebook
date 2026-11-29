import { INSPECTOR_LINE_HOLD_LIMIT_CHARS } from '../constants'

import {
  isNodeInspectorLine,
  mayBeginNodeInspectorLine,
} from './isNodeInspectorLine'

/** One channel's filter of the inspector's own lines: feed text to `write`, call `end` once at the channel's end. */
export type InspectorLineStage = {
  /** Returns the text that is settled now, with every complete inspector line left out; the start of a line that may still become one waits for the rest of its line. */
  write(text: string): string
  /** Releases the unfinished last line it still holds, or nothing when that line is an inspector line. */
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
 * Makes the stateful filter that leaves the inspector's own lines ({@link isNodeInspectorLine}: its `Debugger listening on ws://…` address, the help line, `Debugger attached.` and its other notices) out of one output channel, also where a chunk boundary splits one.
 * Why it exists: the address names the live debugger's endpoint, a connection detail that must stay out of the chat and saved evidence; the attach reads it from the capture's raw announcement instead.
 * Only the start of a line that can still become an inspector line waits for the rest of that line, at most {@link INSPECTOR_LINE_HOLD_LIMIT_CHARS} characters; any other text is released at once, so output keeps its order around a debugger stop, and nothing is released on a timer.
 * Called by {@link captureProcessOutput} for standard error when its caller asks for it ({@link ProcessOutputOptions.dropInspectorLines}): the owned test launch ({@link launchNodeTest}).
 * @returns A fresh {@link InspectorLineStage}; one per channel, never shared.
 * @example
 * const stage = createInspectorLineStage()
 * stage.write('Debugger listening on ws://127.0.0.1:52817/0f3c') // => ''
 * stage.write('-9a1d\nexpect(received).toBe(expected)\n') + stage.end() // => 'expect(received).toBe(expected)\n'
 */
export function createInspectorLineStage(): InspectorLineStage {
  /** The start of the current line, held while it can still become an inspector line. */
  let held = ''
  /** Whether part of the current line was released already: the line is the program's own, whatever follows. */
  let releasedMidLine = false
  /** Reads one piece of the output, the rest of the current line with its line feed (`endsLine`) or the unfinished end of a write, and returns what is settled. */
  const readPiece = (piece: string, endsLine: boolean): string => {
    // A line released in part is the program's own: the rest of it follows at once.
    if (releasedMidLine) {
      releasedMidLine = !endsLine
      return piece
    }
    const line = held + piece
    held = ''
    if (endsLine)
      return isNodeInspectorLine(line.replace(LINE_END, '')) ? '' : line
    // An unfinished line waits only while it may still become an inspector line, and no longer than one can be.
    if (
      line.length <= INSPECTOR_LINE_HOLD_LIMIT_CHARS &&
      mayBeginNodeInspectorLine(withoutCarriageReturn(line))
    ) {
      held = line
      return ''
    }
    releasedMidLine = true
    return line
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
    end(): string {
      const line = held
      held = ''
      releasedMidLine = false
      // A last line without its line feed is left out too when it is a whole inspector line.
      return isNodeInspectorLine(withoutCarriageReturn(line)) ? '' : line
    },
  }
}
