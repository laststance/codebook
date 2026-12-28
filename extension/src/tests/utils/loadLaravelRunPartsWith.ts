import { registerHooks } from 'node:module'
import type { TestContext } from 'node:test'

import { loadLaravelRunParts } from '../../loadLaravelRunParts'
import type { RustLldbEditorApi } from '../../vscodeRustLldbDebugger'

import type { fakeLldbEditor } from './fakeLldbDap'

/** Where the module that stands in for the editor's debug session finds the fake editor of the running test. */
const EDITOR = Symbol.for('codebook.test.laravel-editor')
/** The one module of the loader that needs the editor, and the address of its stand-in. */
const EDITOR_MODULE = './vscodeRustLldbDebugger.js'
const STAND_IN = 'codebook-test:vscodeRustLldbDebugger'

/**
 * Loads the parts of a Laravel run by the very function the window calls, over a fake editor.
 *
 * Why it exists: `import()` inside {@link loadLaravelRunParts} and what it hands on were covered by types alone. Only the module that imports the editor's own `vscode` is replaced, by the real debugger class over the fake editor.
 * @param context - The test, whose end takes the replacement back.
 * @param editor - The fake editor.
 * @param window - What the window gives beside its debug sessions.
 * @returns The parts of one run.
 * @example const parts = await loadLaravelRunPartsWith(context, await fakeLldbEditor(), { confirmRun: async () => true, runClock })
 */
export async function loadLaravelRunPartsWith(
  context: TestContext,
  editor: Awaited<ReturnType<typeof fakeLldbEditor>>,
  window: Omit<Parameters<typeof loadLaravelRunParts>[0], 'adapterHost'>,
) {
  Reflect.set(
    globalThis,
    EDITOR,
    () =>
      new editor.debuggerModule.VscodeRustLldbDebugger(
        editor.host,
        editor.editor as unknown as RustLldbEditorApi,
      ),
  )
  const hooks = registerHooks({
    resolve: (specifier, parent, next) =>
      specifier === EDITOR_MODULE
        ? { url: STAND_IN, format: 'module', shortCircuit: true }
        : next(specifier, parent),
    load: (url, given, next) =>
      url === STAND_IN
        ? {
            format: 'module',
            // Asked at each construction: the module stays loaded for the next test.
            source: `export class VscodeRustLldbDebugger { constructor() { return globalThis[Symbol.for('${EDITOR.description}')]() } }`,
            shortCircuit: true,
          }
        : next(url, given),
  })
  context.after(() => {
    hooks.deregister()
    Reflect.deleteProperty(globalThis, EDITOR)
  })
  return loadLaravelRunParts({ ...window, adapterHost: editor.host })
}
