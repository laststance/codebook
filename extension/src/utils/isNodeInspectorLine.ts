/**
 * The inspector's own notices on standard error, each a whole line: the two that name the live debugger's address are a fixed start and that address, the inspector's loopback WebSocket endpoint ({@link isLoopbackInspectorEndpoint}); every other one, the help line included, is its fixed text alone. Node prints all of them (its help line in one of two wordings); Bun's `node:inspector` and Codebook's Bun test bootstrap print only the first (Bun 1.4.5).
 */
const NODE_INSPECTOR_LINES: readonly {
  start: string
  endsInEndpoint: boolean
}[] = [
  { start: 'Debugger listening on ', endsInEndpoint: true },
  // Node's help line names the debugging guide since nodejs/node PR 62745 (April 2026; Node 24.22.1 and 26.13.1 print it) and the inspector page before it (Node 20, earlier Node 22 and 24 releases); a `For help, see:` line naming any other address is the program's own.
  {
    start: 'For help, see: https://nodejs.org/learn/getting-started/debugging',
    endsInEndpoint: false,
  },
  {
    start: 'For help, see: https://nodejs.org/en/docs/inspector',
    endsInEndpoint: false,
  },
  { start: 'Debugger ending on ', endsInEndpoint: true },
  { start: 'Debugger attached.', endsInEndpoint: false },
  { start: 'Waiting for the debugger to disconnect...', endsInEndpoint: false },
]

/** The first character of each inspector line ({@link NODE_INSPECTOR_LINES}); {@link createInspectorLineStage} looks for where one begins only at a place holding one of them. */
export const NODE_INSPECTOR_LINE_FIRST_CHARACTERS: ReadonlySet<string> =
  new Set(NODE_INSPECTOR_LINES.map(({ start }) => start.charAt(0)))

/** How the inspector's loopback WebSocket endpoint begins, up to its port: Node prints the host it listens on as given (`127.0.0.1` by default, `[::1]` or `localhost`), and Bun's `node:inspector` and Codebook's Bun bootstraps listen on `127.0.0.1` (Node 24.22.1, Bun 1.4.5). */
const LOOPBACK_ENDPOINT_STARTS: readonly string[] = [
  'ws://127.0.0.1:',
  'ws://[::1]:',
  'ws://localhost:',
]

/** The rest of a loopback endpoint after its host: the port, then the path, one word without whitespace (the inspector's target identity). */
const PORT_AND_PATH = /^\d+\/\S+$/

/** The rest of a loopback endpoint after its host, so far: a port still arriving, or the port and the start of its path. */
const PORT_AND_PATH_SO_FAR = /^(?:\d*|\d+\/\S*)$/

/**
 * Tells whether the text after an inspector line's fixed start is the live debugger's address as Node and Bun print it: the inspector's loopback WebSocket endpoint ({@link LOOPBACK_ENDPOINT_STARTS}), a port and a path; a port number, a host name alone or an address off the loopback is the program's own.
 * Called by {@link isNodeInspectorLine} for the text after `Debugger listening on ` or `Debugger ending on `.
 * @param address - The line's text after its fixed start.
 * @returns `true` for a loopback endpoint with a port and a path; `false` for any other text.
 * @example
 * isLoopbackInspectorEndpoint('ws://127.0.0.1:9229/5f0c') // => true
 * isLoopbackInspectorEndpoint('9229') // => false
 * isLoopbackInspectorEndpoint('ws://example.test:9229/5f0c') // => false
 */
function isLoopbackInspectorEndpoint(address: string): boolean {
  return LOOPBACK_ENDPOINT_STARTS.some(
    (endpointStart) =>
      address.startsWith(endpointStart) &&
      PORT_AND_PATH.test(address.slice(endpointStart.length)),
  )
}

/**
 * Tells whether the text after an unfinished inspector line's fixed start can still grow into the live debugger's address ({@link isLoopbackInspectorEndpoint}), so the line is held only while it may still name one.
 * Called by {@link mayBeginNodeInspectorLine} for the text after `Debugger listening on ` or `Debugger ending on ` that has arrived so far.
 * @param address - The text after the line's fixed start, so far.
 * @returns `true` while more text could complete a loopback endpoint (a whole one included, since its path may still grow); `false` once it cannot.
 * @example
 * mayBeginLoopbackInspectorEndpoint('ws://[::') // => true
 * mayBeginLoopbackInspectorEndpoint('ws://127.0.0.1:9229/5f') // => true
 * mayBeginLoopbackInspectorEndpoint('92') // => false
 */
function mayBeginLoopbackInspectorEndpoint(address: string): boolean {
  return LOOPBACK_ENDPOINT_STARTS.some(
    (endpointStart) =>
      endpointStart.startsWith(address) ||
      (address.startsWith(endpointStart) &&
        PORT_AND_PATH_SO_FAR.test(address.slice(endpointStart.length))),
  )
}

/**
 * Tells whether a complete output line, without its line end, is one of the inspector's own lines ({@link NODE_INSPECTOR_LINES}): the one definition the test replay's Application pane folds into its muted count and the owned test launch leaves out of its output.
 * Called by {@link indexNodeTestOutput} for each standard-error line of a recorded test output, and by {@link createInspectorLineStage} for the end of each line it filters, from each place where one may begin.
 * @param line - One line, without its line feed.
 * @returns `true` for an inspector line; `false` for any other line, also one that only starts like one.
 * @example
 * isNodeInspectorLine('Debugger listening on ws://127.0.0.1:9229/5f0c') // => true
 * isNodeInspectorLine('Debugger listening on 9229') // => false
 * isNodeInspectorLine('Debugger listening on port 3000 for requests') // => false
 * isNodeInspectorLine('For help, see: https://nodejs.org/api/fs.html') // => false
 */
export function isNodeInspectorLine(line: string): boolean {
  return NODE_INSPECTOR_LINES.some(
    ({ start, endsInEndpoint }) =>
      line.startsWith(start) &&
      (endsInEndpoint
        ? isLoopbackInspectorEndpoint(line.slice(start.length))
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
 * mayBeginNodeInspectorLine('Debugger listening on 92') // => false
 * mayBeginNodeInspectorLine('Debugging the cache') // => false
 * mayBeginNodeInspectorLine('For help, see: https://nodejs.org/api') // => false
 */
export function mayBeginNodeInspectorLine(text: string): boolean {
  return NODE_INSPECTOR_LINES.some(
    ({ start, endsInEndpoint }) =>
      start.startsWith(text) ||
      (endsInEndpoint &&
        text.startsWith(start) &&
        mayBeginLoopbackInspectorEndpoint(text.slice(start.length))),
  )
}
