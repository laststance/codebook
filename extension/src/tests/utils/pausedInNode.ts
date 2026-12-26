import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import type { Protocol } from 'devtools-protocol'

import { Cdp } from '../../runtimeSupport/cdp'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { inspectConfiguredValues } from '../../utils/inspectConfiguredValues'
import { readNodeInspectorEndpoint } from '../../utils/readNodeInspectorEndpoint'
import { renamedVariableReader } from '../../utils/renamedVariableReader'

import { removeTestFolder } from './removeTestFolder'

/** Loads the module named on the command line, puts its exports on the global object and stays alive for the debugger. */
const HOST =
  'globalThis.ran = {}; Object.assign(globalThis.ran, await import(process.argv[1])); setInterval(() => {}, 1000)'

/** What {@link pausedInNode} runs. */
type RecordedScript = {
  /** The script's text. */
  text: string
  /** Its source map. */
  sourceMap: string
  /** The file name's ending: `mjs` for a module of the page, `cjs` for what Vite's module runner evaluates. */
  extension: 'mjs' | 'cjs'
}

/**
 * Runs a recorded script in a Node process of its own and pauses it under V8's real debugger, so a test reads values as V8 answers for them: its scopes, the variables it does not list, and its own errors.
 * @param context - The test, whose end stops the process.
 * @param script - The script.
 * @returns A way to call one of its functions, pause at a line and read names there as the run does.
 * @example
 * const { valuesAt } = await pausedInNode(context, { text, sourceMap, extension: 'mjs' })
 * await valuesAt('ran.send(1, "Milk")', 'const sent =', ['title']) // => { title: 'Milk' }
 */
export async function pausedInNode(
  context: TestContext,
  script: RecordedScript,
) {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-paused-in-node-'))
  const file = join(folder, `recorded.${script.extension}`)
  await writeFile(file, script.text)
  const child = spawn(
    process.execPath,
    ['--inspect=127.0.0.1:0', '--input-type=module', '-e', HOST, file],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  let printed = ''
  child.stderr.on('data', (chunk) => (printed += String(chunk)))
  context.after(async () => {
    child.kill('SIGKILL')
    if (child.exitCode === null && child.signalCode === null)
      await once(child, 'exit')
    await removeTestFolder(folder)
  })
  const endpoint = await waitUntil(
    () => readNodeInspectorEndpoint(printed),
    'the address of the inspector',
  )
  const cdp = await Cdp.connect(endpoint, () => undefined)
  context.after(() => cdp.close())
  let scriptId: string | undefined
  // What Vite evaluates names itself by its own `sourceURL`, so it is known by its text.
  cdp.on('Debugger.scriptParsed', (parsed) => {
    if (parsed.sourceMapURL?.startsWith('data:')) scriptId = parsed.scriptId
  })
  await cdp.request('Debugger.enable', {})
  await waitUntil(async () => {
    const { result } = await cdp.request('Runtime.evaluate', {
      expression: 'Object.keys(globalThis.ran ?? {}).length',
    })
    return Number(result.value) > 0
  }, 'the loaded script')
  const { scriptSource } = await cdp.request('Debugger.getScriptSource', {
    scriptId: scriptId!,
  })
  return {
    /** Calls a function, pauses at the first place of a text and reads names there. */
    valuesAt: async (
      call: string,
      place: string,
      paths: readonly string[],
    ): Promise<Record<string, unknown>> => {
      const before = scriptSource.slice(0, scriptSource.indexOf(place))
      const lines = before.split('\n')
      const { breakpointId } = await cdp.request('Debugger.setBreakpoint', {
        location: {
          scriptId: scriptId!,
          lineNumber: lines.length - 1,
          columnNumber: lines.at(-1)!.length,
        },
      })
      const paused = new Promise<Protocol.Debugger.PausedEvent>((resolve) =>
        cdp.on('Debugger.paused', resolve),
      )
      const answer = cdp.request('Runtime.evaluate', { expression: call })
      const frame = (await paused).callFrames[0]!
      const variableOf = await renamedVariableReader({
        script: scriptSource,
        sourceMap: script.sourceMap,
        frame,
        paths,
        propertiesOf: (objectId) =>
          cdp.request('Runtime.getProperties', {
            objectId,
            ownProperties: true,
          }),
      })
      const { values, unavailableValues } = await inspectConfiguredValues(
        (parameters) => cdp.request('Debugger.evaluateOnCallFrame', parameters),
        frame.callFrameId,
        paths.map((path) => ({ mode: 'value', path, required: false })),
        () => {},
        (text) => text,
        variableOf,
      )
      await cdp.request('Debugger.removeBreakpoint', { breakpointId })
      await cdp.request('Debugger.resume', {})
      await answer
      return Object.fromEntries(
        paths.map((path) => [
          path,
          values[`value:${path}`] ??
            unavailableValues.find((entry) => entry.path === `value:${path}`)
              ?.reason,
        ]),
      )
    },
  }
}
