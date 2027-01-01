import { z } from 'zod'

import type { ResolvedExtensionGesture } from './chromeExtensionContracts'
import type { ExtensionPauseState } from './chromeExtensionDebugger'
import { EXTENSION_ELEMENT_NAME_LIMIT_CHARS } from './constants'
import { StudyError } from './errors'
import type { PageSize } from './runtimeSupport/utils/pageMetricsOf'
import {
  describeGestureFindings,
  type GestureFindings,
} from './utils/describeGestureFindings'
import { hiddenControlHint } from './utils/hiddenControlHint'
import { isFrameAtPoint } from './utils/isFrameAtPoint'
import type { PagePoint } from './utils/locateDragInPage'
import {
  watchGestureInPage,
  type GestureEvent,
} from './utils/watchGestureInPage'

/** What a gesture needs of the extension's surface; the executor's own session, step rules and pause state. */
export type ExtensionGestureSurface = {
  /** Sends one command to the surface under the executor's step rules. */
  send(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>>
  /** Finds the one element of a selector in the given world of the page; `undefined` when there is not exactly one. */
  select(selector: string, contextId: number): Promise<string | undefined>
  /** The run's refusal of a selector that names no element, or more than one. */
  notFound(selector: string): StudyError
  /** Waits until no part of the run is paused. @throws Once the run goes on no more. */
  untilRunning(): Promise<void>
  pauseState: Pick<ExtensionPauseState, 'isPaused' | 'onChange'>
  sleep(delayMs: number): Promise<void>
  /** Hears the data of each drag that the page begins while interception is on. @returns What ends the listening. */
  onDragIntercepted(listener: (data: unknown) => void): () => void
  /** The size of the run's page, for the words about a hidden element; absent for a popup. */
  pageSize?: PageSize
  /** Hides in a name of the page what nobody may read. */
  shownText(text: string): string
}

/** A gesture that was looked at and can be sent once. */
export type PreparedExtensionGesture = {
  /**
   * Sends its inputs; each waits until nothing of the run is paused, so that a stop shows the state of that moment.
   * @returns What the page did not get, as {@link describeGestureFindings} says it; `undefined` for a gesture that went as declared.
   * @throws {@link StudyError} `INPUT_PARTIAL` with `details.reason` when the page ended it half way; the failure of an input otherwise.
   */
  send(): Promise<string | undefined>
  /** Whether the last input was sent; a gesture that ended before did not take place. */
  isAllSent(): boolean
}

const gestureEventsSchema: z.ZodType<GestureEvent[]> = z.array(
  z.object({
    name: z.string(),
    isOnStart: z.boolean(),
    isOnTarget: z.boolean(),
    isPrevented: z.boolean(),
    element: z.string(),
  }),
)
const frameTreeSchema = z.object({
  frameTree: z.object({ frame: z.object({ id: z.string() }) }),
})
const worldSchema = z.object({ executionContextId: z.number() })
const objectSchema = z.object({ result: z.object({ objectId: z.string() }) })
const valueSchema = z.object({ result: z.object({ value: z.unknown() }) })

/** The name under which the browser lists the world of the watch. */
const GESTURE_WORLD_NAME = 'Codebook gesture watch'

/** How a drag was let go. */
export type DragEnding = Omit<GestureFindings, 'events'>

/** What the reasons of {@link locateClickCentre} say to a reader. */
const UNREACHED_WORDS: Record<string, string> = {
  'element-obscured': 'something else covers it',
  'element-has-no-size': 'it takes no room on the page',
  'element-detached': 'it is no longer on the page',
}

/** Says that the pointer does not reach an element, and why; of a hidden one also at which size of the page. Called for the refusals of a click, a right click and a drag. @example unreached('#tea', 'element-obscured', undefined) // => 'the pointer does not reach #tea: something else covers it.' */
export const unreached = (
  selector: string,
  reason: string,
  pageSize: PageSize | undefined,
): string =>
  `the pointer does not reach ${selector}: ${UNREACHED_WORDS[reason] ?? reason}.${reason === 'element-has-no-size' ? hiddenControlHint(pageSize) : ''}`

/** Names an action in a sentence for the learner. */
const nameOf = ({ index, title }: ResolvedExtensionGesture): string =>
  `Operation ${index} (${title})`

/** Words the refusal of a gesture that sent nothing: the run stays ready. Called while a gesture is looked at. @param sentence - Why, without a capital. @param reason - What `details.reason` names. @example gestureRefusal(drag, 'something else covers it.', 'element-obscured').code // => 'INPUT_NOT_ACCEPTED' */
export function gestureRefusal(
  gesture: ResolvedExtensionGesture,
  sentence: string,
  reason: string,
): StudyError {
  const message = `${nameOf(gesture)} was not sent: ${sentence}`
  return new StudyError(
    'INPUT_NOT_ACCEPTED',
    message,
    message,
    `Nothing was sent and the run is still ready. When the page may still be changing, try the action once more with a new key; else stop this run, correct configuration.clicks[${gesture.index - 1}] and start one new run. Side effects: none. See codebook://help/chrome-extension#gestures.`,
    undefined,
    { clickIndex: gesture.index, sent: 'not-sent', reason },
  )
}

/** Words the failure of a gesture that the page met half way: the run ends. Called while a drag is under way. @param sentence - Why, without a capital. @param reason - What `details.reason` names. @example partialGesture(drag, 'the page took the target away.', 'drag-target-gone').code // => 'INPUT_PARTIAL' */
export function partialGesture(
  gesture: ResolvedExtensionGesture,
  sentence: string,
  reason: string,
): StudyError {
  const message = `${nameOf(gesture)} did not end: ${sentence}`
  return new StudyError(
    'INPUT_PARTIAL',
    message,
    message,
    'The page got a part of the action and may have answered it. The run has ended, and Codebook sent nothing more. Tell the learner which part was sent; start one new run only if they ask. Recovery: new run, at most one. Side effects: partial. See codebook://help/chrome-extension#gestures.',
    undefined,
    { clickIndex: gesture.index, sent: 'partly', reason },
  )
}

/**
 * A world of the page that its code cannot reach: the elements of a gesture are found, measured and watched there.
 * Opened once for each gesture by {@link prepareExtensionGesture}.
 * @example const page = await GesturePage.open(surface); const elementId = await page.find('#tea')
 */
export class GesturePage {
  private constructor(
    private readonly surface: ExtensionGestureSurface,
    private readonly contextId: number,
  ) {}

  static async open(surface: ExtensionGestureSurface): Promise<GesturePage> {
    const { frameTree } = frameTreeSchema.parse(
      await surface.send('Page.getFrameTree', {}),
    )
    const { executionContextId } = worldSchema.parse(
      await surface.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: GESTURE_WORLD_NAME,
      }),
    )
    return new GesturePage(surface, executionContextId)
  }

  /** Finds the element of a declared end. @throws The run's refusal when there is not exactly one. */
  async find(selector: string): Promise<string> {
    const elementId = await this.findNow(selector)
    if (elementId === undefined) throw this.surface.notFound(selector)
    return elementId
  }

  /** Looks what a selector names at this moment; `undefined` when it is not exactly one element. */
  findNow(selector: string): Promise<string | undefined> {
    return this.surface.select(selector, this.contextId)
  }

  /** Tells whether a place of the page lies in a frame. */
  async isFrameAt(objectId: string, { x, y }: PagePoint): Promise<boolean> {
    const answer = await this.ask(
      objectId,
      `function(x, y) { return (${isFrameAtPoint.toString()})(x, y) }`,
      [{ value: x }, { value: y }],
    )
    return answer === true
  }

  /** Calls a function of the page's world and takes its answer as a value. */
  async ask(
    objectId: string,
    functionDeclaration: string,
    args: readonly { objectId?: string; value?: unknown }[] = [],
  ): Promise<unknown> {
    const answer = await this.surface.send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration,
      arguments: args,
      returnByValue: true,
    })
    return valueSchema.parse(answer).result.value
  }

  /** Begins the watch. @returns The object that {@link watchGestureInPage} answers. */
  async watch(
    startId: string,
    targetId: string | undefined,
    names: readonly string[],
    selectors: { from?: string; to?: string } = {},
  ): Promise<string> {
    const answer = await this.surface.send('Runtime.callFunctionOn', {
      objectId: startId,
      functionDeclaration: `function(to, names, selectors) { return (${watchGestureInPage.toString()})(this, to, names, selectors) }`,
      arguments: [
        targetId === undefined ? {} : { objectId: targetId },
        { value: names },
        { value: selectors },
      ],
    })
    return objectSchema.parse(answer).result.objectId
  }

  /** Reads what the watch noted until now. */
  async readWatch(watchId: string): Promise<GestureEvent[]> {
    return gestureEventsSchema.parse(
      await this.ask(watchId, 'function() { return this.read() }'),
    )
  }

  /**
   * Reads the watch once the page has had a turn of its own.
   *
   * Why it exists: an editor's debugger tells of a stop later than the page stands in it, and a page that stands still answers a question. Its timers run only when it goes on, so this answer never comes from the middle of a handler.
   */
  async readWatchAfterTurn(watchId: string): Promise<GestureEvent[]> {
    const answer = await this.surface.send('Runtime.callFunctionOn', {
      objectId: watchId,
      functionDeclaration:
        'function() { return new Promise((resolve) => setTimeout(() => resolve(this.read()), 0)) }',
      awaitPromise: true,
      returnByValue: true,
    })
    return gestureEventsSchema.parse(valueSchema.parse(answer).result.value)
  }

  /** Ends the watch and reads it a last time. @returns `undefined` when the page is gone or does not answer: what it got is not known then. */
  endWatch(watchId: string): Promise<GestureEvent[] | undefined> {
    return this.ask(watchId, 'function() { return this.end() }').then(
      (events) => gestureEventsSchema.safeParse(events).data,
      (error: unknown) => {
        // A dialog without an answer, or the end of the run, is no silence of the page.
        if (error instanceof StudyError) throw error
        return undefined
      },
    )
  }
}

/** Sends one input of the mouse, with the buttons that are held then. Called for each input of a right click and of a drag. @example await sendMouse(surface, 'mousePressed', { x: 80, y: 40 }, 'left') */
export function sendMouse(
  surface: ExtensionGestureSurface,
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
  { x, y }: PagePoint,
  button: 'left' | 'right' | 'none',
): Promise<Record<string, unknown>> {
  const held = { left: 1, right: 2, none: 0 }[button]
  return surface.send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button,
    buttons: type === 'mouseReleased' ? 0 : held,
    clickCount: type === 'mouseMoved' ? 0 : 1,
  })
}

/** Names the element of an event for the learner: bounded, and without what nobody may read. */
function shownElement(
  surface: ExtensionGestureSurface,
  { element }: GestureEvent,
): string {
  const shown = surface.shownText(element)
  return shown.length > EXTENSION_ELEMENT_NAME_LIMIT_CHARS
    ? `${shown.slice(0, EXTENSION_ELEMENT_NAME_LIMIT_CHARS)}…`
    : shown
}

/**
 * Tells what the page did not get, once the last input of a gesture was answered and no part of the run is paused.
 * Called at the end of a right click and of a drag.
 * @param readEvents - Reads the watch; `undefined` when the page is gone.
 * @param more - How a drag was let go.
 * @returns The text of {@link describeGestureFindings}.
 * @example await gestureFindingsOf(surface, click, () => page.endWatch(watchId)) // => undefined
 */
export async function gestureFindingsOf(
  surface: ExtensionGestureSurface,
  gesture: ResolvedExtensionGesture,
  readEvents: () => Promise<GestureEvent[] | undefined>,
  more: DragEnding = {},
): Promise<string | undefined> {
  await surface.untilRunning()
  const events = await readEvents()
  return describeGestureFindings(
    nameOf(gesture),
    events && { events, ...more },
    (event) => shownElement(surface, event),
  )
}
