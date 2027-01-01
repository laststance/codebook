import type { TestContext } from 'node:test'

import {
  createChromeExtensionActionExecutor,
  type ExtensionExecutorInput,
} from '../../chromeExtensionActionExecutor'
import type {
  FlatCdpConnection,
  ResolvedExtensionClick,
} from '../../chromeExtensionContracts'
import { ExtensionPauseSet } from '../../chromeExtensionPauseSet'
import type { StudyError } from '../../errors'
import {
  pageMetricsOf,
  type PageSize,
} from '../../runtimeSupport/utils/pageMetricsOf'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

import { openRealChromePage } from './realChromePage'

const SURFACE_SESSION = 'surface-session'

/** One declared right click. @example rightClickOn('#tea') */
export const rightClickOn = (selector: string): ResolvedExtensionClick => ({
  index: 1,
  title: 'Open the menu',
  kind: 'contextmenu',
  selector,
  inputs: [],
})

/** One declared drag. @example dragOf('#tea', '#bread') */
export const dragOf = (
  selector: string,
  to: string,
  dialog?: 'accept' | 'dismiss',
): ResolvedExtensionClick => ({
  index: 1,
  title: 'Move Tea',
  kind: 'drag',
  selector,
  to,
  inputs: [],
  ...(dialog && { dialog }),
})

/** What an executor under test told its run, in order. */
export type ToldByExecutor = {
  notes: string[]
  /** The actions whose first effect was told. */
  begun: number[]
  inputs: string[]
}

/**
 * Makes the action executor of an extension run over a connection of the test's own, and keeps what it tells.
 * Called by the tests of the right click, the drag and the toolbar button.
 * @param cdp - The connection to the surface.
 * @param more - What the test sets itself.
 * @returns The executor, the run's pauses and what was told.
 * @example const { executor, told } = gestureExecutor(surface.connection)
 */
export function gestureExecutor(
  cdp: FlatCdpConnection,
  more: Partial<ExtensionExecutorInput> = {},
) {
  const pauses = new ExtensionPauseSet()
  const told: ToldByExecutor = { notes: [], begun: [], inputs: [] }
  const connection: FlatCdpConnection = {
    ...cdp,
    request: (method, params, ...rest) => {
      const isInput = /^Input\.dispatch|^Extensions\./.test(method)
      if (isInput) told.inputs.push(String(params.type ?? method))
      return cdp.request(method, params, ...rest)
    },
  }
  const executor = createChromeExtensionActionExecutor({
    cdp: connection,
    surfaceSessionId: SURFACE_SESSION,
    extensionId: 'abcdefghijklmnopabcdefghijklmnop',
    pauseState: pauses,
    assertActionCurrent: () => {},
    record: () => undefined,
    roots: { storage: [], workspace: '/Users/ada/notes' },
    settleMs: 10,
    onValueNote: (note) => told.notes.push(note),
    onFirstEffect: (clickIndex) => told.begun.push(clickIndex),
    ...more,
  })
  return { executor, pauses, told }
}

/** Opens a declared pause, as the debugger does when a stop is reached. @example const pause = openPause(pauses, 'worker-session') */
export function openPause(pauses: ExtensionPauseSet, sessionId: string) {
  return pauses.open({
    sessionId,
    threadId: 1,
    context: sessionId === SURFACE_SESSION ? 'page' : 'service-worker',
    reason: 'breakpoint',
    kind: 'declared',
    stopIndex: 1,
    status: 'captured',
    pausedAtMs: 0,
  })
}

/**
 * Opens a made-up page in the real Chrome with the extension run's executor over it; a `debugger` statement of the page is a pause of the run until the test continues it.
 * @param context - The test.
 * @param html - The page.
 * @param more - What the test sets itself for the executor.
 * @param pauseToldAfterMs - How much later than the page stops the run hears of it, as through an editor's debugger.
 * @returns `undefined` when the test was skipped, as {@link openRealChromePage} answers.
 * @example const page = await openGesturePage(context, '<p id="tea">Tea</p>'); if (!page) return
 */
export async function openGesturePage(
  context: TestContext,
  html: string,
  more: Partial<ExtensionExecutorInput> = {},
  pauseToldAfterMs = 0,
) {
  const page = await openRealChromePage(context, html)
  if (!page) return undefined
  const { cdp, origin } = page
  const connection = {
    // The page's own connection carries no session; the executor hears its events as those of its surface.
    request: (method: string, params: Record<string, unknown>) =>
      cdp.request(method as 'Runtime.evaluate', params as never),
    // This connection keeps its listeners for good, so one that was ended is passed over.
    on: (
      method: string,
      listener: (params: never, session: string) => void,
    ) => {
      let isListening = true
      cdp.on(method as 'Debugger.paused', (params) => {
        if (isListening) listener(params as never, SURFACE_SESSION)
      })
      return (): void => {
        isListening = false
      }
    },
    onClose: () => () => undefined,
    close: () => undefined,
  } as unknown as FlatCdpConnection
  const harness = gestureExecutor(connection, {
    surfaceOrigin: origin,
    ...more,
  })
  cdp.on('Debugger.paused', () => {
    const tell = () => void openPause(harness.pauses, SURFACE_SESSION)
    if (pauseToldAfterMs === 0) tell()
    else setTimeout(tell, pauseToldAfterMs)
  })
  cdp.on('Debugger.resumed', () => void harness.pauses.close(SURFACE_SESSION))
  await cdp.request('Debugger.enable', {})
  context.after(() => harness.executor.dispose())
  return {
    ...harness,
    read: async (expression: string): Promise<unknown> =>
      (
        await cdp.request('Runtime.evaluate', {
          expression,
          returnByValue: true,
        })
      ).result.value,
    resume: (): Promise<void> => cdp.request('Debugger.resume', {}),
    /** Gives the page a size, as a run does before it opens. */
    setSize: (size: PageSize): Promise<void> =>
      cdp.request('Emulation.setDeviceMetricsOverride', pageMetricsOf(size)),
    /** Opens an empty page in front of this one, as an extension does that shows a page of its own. */
    async coverWithAnotherPage(): Promise<void> {
      const { targetId } = await cdp.request('Target.createTarget', {
        url: 'about:blank',
      })
      context.after(() =>
        cdp.request('Target.closeTarget', { targetId }).catch(() => undefined),
      )
      await waitUntil(
        async () =>
          (
            await cdp.request('Runtime.evaluate', {
              expression: 'document.visibilityState',
              returnByValue: true,
            })
          ).result.value === 'hidden',
        'the other page to stand in front',
      )
    },
    /** Runs one action to the end of its work. */
    async perform(action: ResolvedExtensionClick): Promise<void> {
      await (
        await harness.executor.run(action)
      ).completed
    },
  }
}

/** Gives the failure of some work. @example const failure = await failureOf(page.perform(action)) */
export async function failureOf(work: Promise<unknown>): Promise<StudyError> {
  return work.then(
    () => {
      throw new Error('The work did not fail.')
    },
    (error: StudyError) => error,
  )
}
