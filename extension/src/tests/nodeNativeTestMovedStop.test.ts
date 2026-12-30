import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { citedStatementLineRule } from '../utils/citedStatementLineRule'

import {
  createTempRepo,
  launchRealNodeNativeTest,
  NODE_CASE_TIMEOUT_MS,
  writeRepoFile,
} from './utils/nodeNativeTestHarness'

/** A module whose first statement has its value on the line below, and a comment above the next statement. */
const LIBRARY = [
  'export function total(rows) {',
  '  const sum =',
  '    rows.reduce((all, row) => all + row, 0)',
  '  // the answer',
  '  return sum',
  '}',
  '',
].join('\n')

const TEST = `import { test } from 'node:test'
test('adds the rows', async () => {
  const { total } = await import('./total.mjs')
  if (total([1, 2]) !== 3) throw new Error('wrong total')
})
`

// Value: protects=the rule standing on what Node does: a stop on `const sum =` of a module that the test loads later pauses on the next line, which is the stop, and one on a comment pauses in the next statement, which is not; fails_when=the rule takes or refuses a line by a guess of its own; why_new=no test compared the rule with a real pause; seam=Node's own inspector in place of the editor's debugger; no_claim=what js-debug makes of a source map
test(
  'the line where a real Node test pauses for a stop belongs to the stop only within its statement',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const root = await createTempRepo(context)
    await writeRepoFile(root, 'package.json', '{ "type": "module" }\n')
    const library = await writeRepoFile(root, 'total.mjs', LIBRARY)
    await writeRepoFile(root, 'total.test.mjs', TEST)
    const { owned, bindCdpForDisconnect } = await launchRealNodeNativeTest(
      context,
      {
        root,
        testFile: 'total.test.mjs',
        testText: TEST,
        testTitles: ['adds the rows'],
      },
    )
    const signal = new AbortController().signal
    const cdp = await Cdp.connect(
      await owned.inspectorEndpoint(signal),
      () => undefined,
    )
    context.after(() => cdp.close())
    bindCdpForDisconnect(cdp)
    const pausedLines = new Map<string, number>()
    cdp.on('Debugger.paused', ({ callFrames, hitBreakpoints = [] }) => {
      for (const id of hitBreakpoints)
        pausedLines.set(id, callFrames[0]!.location.lineNumber + 1)
      cdp.request('Debugger.resume', {}).catch(() => undefined)
    })
    await cdp.request('Debugger.enable', {})
    /** Sets a breakpoint at column 3 of a line of the module, which is not loaded yet. */
    const setAt = async (line: number): Promise<string> =>
      (
        await cdp.request('Debugger.setBreakpointByUrl', {
          url: pathToFileURL(library).href,
          lineNumber: line - 1,
          columnNumber: 2,
        })
      ).breakpointId
    const onStatement = await setAt(2)
    const onComment = await setAt(4)

    // Act
    cdp
      .request('Runtime.runIfWaitingForDebugger', undefined)
      .catch(() => undefined)
    const result = await owned.result(signal)
    const isTheStop = (declaredLine: number, id: string): boolean =>
      citedStatementLineRule(
        [{ path: 'total.mjs', hash: sha256(LIBRARY), text: LIBRARY }],
        {
          path: 'total.mjs',
          hash: sha256(LIBRARY),
          line: declaredLine,
          column: 3,
        },
      ).accepts(pausedLines.get(id)!)

    // Assert
    assert.equal(result.exitCode, 0)
    assert.deepEqual(
      [pausedLines.get(onStatement), pausedLines.get(onComment)],
      [3, 5],
    )
    assert.deepEqual(
      [isTheStop(2, onStatement), isTheStop(4, onComment)],
      [true, false],
    )
  },
)
