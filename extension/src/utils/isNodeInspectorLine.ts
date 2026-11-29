/**
 * The inspector's own notices on standard error: each line is a fixed start, and the ones that name an address or a help page end in one word without whitespace. Node prints all of them; Bun's `node:inspector` and Codebook's Bun test bootstrap print the first (Bun 1.4.5).
 */
const NODE_INSPECTOR_LINES: readonly {
  start: string
  endsInWord: boolean
}[] = [
  { start: 'Debugger listening on ', endsInWord: true },
  // Node's help address changed (Node 24: https://nodejs.org/learn/getting-started/debugging), so any nodejs.org address counts.
  { start: 'For help, see: https://nodejs.org/', endsInWord: true },
  { start: 'Debugger ending on ', endsInWord: true },
  { start: 'Debugger attached.', endsInWord: false },
  { start: 'Waiting for the debugger to disconnect...', endsInWord: false },
]

/** One word without whitespace, the end of an inspector line that names an address. */
const ONE_WORD = /^\S+$/

/** No more than one word without whitespace, so far: the end of an inspector line that may still be arriving. */
const AT_MOST_ONE_WORD = /^\S*$/

/**
 * Tells whether a complete output line, without its line end, is one of the inspector's own lines ({@link NODE_INSPECTOR_LINES}): the one definition the test replay's Application pane folds into its muted count and the owned test launch leaves out of its output.
 * Called by {@link indexNodeTestOutput} for each standard-error line of a recorded test output, and by {@link createInspectorLineStage} for each line it filters.
 * @param line - One line, without its line feed.
 * @returns `true` for an inspector line; `false` for any other line, also one that only starts like one.
 * @example
 * isNodeInspectorLine('Debugger listening on ws://127.0.0.1:9229/5f0c') // => true
 * isNodeInspectorLine('Debugger listening on port 3000 for requests') // => false
 */
export function isNodeInspectorLine(line: string): boolean {
  return NODE_INSPECTOR_LINES.some(
    ({ start, endsInWord }) =>
      line.startsWith(start) &&
      (endsInWord
        ? ONE_WORD.test(line.slice(start.length))
        : line.length === start.length),
  )
}

/**
 * Tells whether the start of a line whose end has not arrived yet can still become one of the inspector's own lines ({@link isNodeInspectorLine}), so a filter holds it for the rest of the line instead of releasing a part of the live debugger's address.
 * Called by {@link createInspectorLineStage} for the unfinished last line of each output chunk.
 * @param text - The start of a line, without a line feed.
 * @returns `true` while more text could complete an inspector line (a whole one included, since an address may still grow); `false` once it cannot.
 * @example
 * mayBeginNodeInspectorLine('Debugger list') // => true
 * mayBeginNodeInspectorLine('Debugger listening on ws://127.0.0.1:9229/5f') // => true
 * mayBeginNodeInspectorLine('Debugging the cache') // => false
 */
export function mayBeginNodeInspectorLine(text: string): boolean {
  return NODE_INSPECTOR_LINES.some(
    ({ start, endsInWord }) =>
      start.startsWith(text) ||
      (endsInWord &&
        text.startsWith(start) &&
        AT_MOST_ONE_WORD.test(text.slice(start.length))),
  )
}
