/**
 * The inspector's own notices on standard error, each a whole line: the two that name the live debugger's address are a fixed start and that address, one word without whitespace; every other one, the help line included, is its fixed text alone. Node prints all of them (its help line in one of two wordings); Bun's `node:inspector` and Codebook's Bun test bootstrap print only the first (Bun 1.4.5).
 */
const NODE_INSPECTOR_LINES: readonly {
  start: string
  endsInWord: boolean
}[] = [
  { start: 'Debugger listening on ', endsInWord: true },
  // Node's help line names the debugging guide since nodejs/node PR 62745 (April 2026; Node 24.22.1 and 26.13.1 print it) and the inspector page before it (Node 20, earlier Node 22 and 24 releases); a `For help, see:` line naming any other address is the program's own.
  {
    start: 'For help, see: https://nodejs.org/learn/getting-started/debugging',
    endsInWord: false,
  },
  {
    start: 'For help, see: https://nodejs.org/en/docs/inspector',
    endsInWord: false,
  },
  { start: 'Debugger ending on ', endsInWord: true },
  { start: 'Debugger attached.', endsInWord: false },
  { start: 'Waiting for the debugger to disconnect...', endsInWord: false },
]

/** The first character of each inspector line ({@link NODE_INSPECTOR_LINES}); {@link createInspectorLineStage} looks for where one begins only at a place holding one of them. */
export const NODE_INSPECTOR_LINE_FIRST_CHARACTERS: ReadonlySet<string> =
  new Set(NODE_INSPECTOR_LINES.map(({ start }) => start.charAt(0)))

/** One word without whitespace, the end of an inspector line that names an address. */
const ONE_WORD = /^\S+$/

/** No more than one word without whitespace, so far: the end of an inspector line that may still be arriving. */
const AT_MOST_ONE_WORD = /^\S*$/

/**
 * Tells whether a complete output line, without its line end, is one of the inspector's own lines ({@link NODE_INSPECTOR_LINES}): the one definition the test replay's Application pane folds into its muted count and the owned test launch leaves out of its output.
 * Called by {@link indexNodeTestOutput} for each standard-error line of a recorded test output, and by {@link createInspectorLineStage} for the end of each line it filters, from each place where one may begin.
 * @param line - One line, without its line feed.
 * @returns `true` for an inspector line; `false` for any other line, also one that only starts like one.
 * @example
 * isNodeInspectorLine('Debugger listening on ws://127.0.0.1:9229/5f0c') // => true
 * isNodeInspectorLine('Debugger listening on port 3000 for requests') // => false
 * isNodeInspectorLine('For help, see: https://nodejs.org/api/fs.html') // => false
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
 * Tells whether the text of a line whose end has not arrived yet, from one place on, can still become one of the inspector's own lines ({@link isNodeInspectorLine}), so a filter holds it for the rest of the line instead of releasing a part of the live debugger's address.
 * Called by {@link createInspectorLineStage} for the unfinished end of each line it filters, from each place where one may begin.
 * @param text - The end of an unfinished line from one place on, without a line feed.
 * @returns `true` while more text could complete an inspector line (a whole one included, since an address may still grow); `false` once it cannot.
 * @example
 * mayBeginNodeInspectorLine('Debugger list') // => true
 * mayBeginNodeInspectorLine('Debugger listening on ws://127.0.0.1:9229/5f') // => true
 * mayBeginNodeInspectorLine('Debugging the cache') // => false
 * mayBeginNodeInspectorLine('For help, see: https://nodejs.org/api') // => false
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
