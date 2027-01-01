import { z } from 'zod'

import type { ResolvedExtensionGesture } from './chromeExtensionContracts'
import {
  EXTENSION_DRAG_DATA_BOUND_MS,
  EXTENSION_DRAG_END_LOOKS,
  EXTENSION_DRAG_LIFT_MOVES,
  EXTENSION_DRAG_LIFT_PX,
  EXTENSION_DRAG_MOVE_INTERVAL_MS,
  EXTENSION_DRAG_POINTER_MOVES,
  EXTENSION_DRAG_SAME_PLACE_PX,
} from './constants'
import { StudyError } from './errors'
import {
  gestureFindingsOf,
  GesturePage,
  gestureRefusal,
  partialGesture,
  sendMouse,
  unreached,
  type DragEnding,
  type ExtensionGestureSurface,
  type PreparedExtensionGesture,
} from './extensionGesturePage'
import type { PageSize } from './runtimeSupport/utils/pageMetricsOf'
import { locateClickCentre } from './utils/locateClickCentre'
import {
  locateDragInPage,
  type DragPlaces,
  type PagePoint,
} from './utils/locateDragInPage'
import { withPausableDeadline } from './utils/withPausableDeadline'

const pointSchema = z.object({ x: z.number(), y: z.number() })
const dragPlacesSchema: z.ZodType<DragPlaces> = z.discriminatedUnion('ready', [
  z.object({ ready: z.literal(true), start: pointSchema, end: pointSchema }),
  z.object({
    ready: z.literal(false),
    reason: z.string(),
    about: z.enum(['start', 'end']),
    start: pointSchema,
    end: pointSchema,
    view: z.object({ width: z.number(), height: z.number() }),
  }),
])
const targetPlaceSchema = z.enum(['there', 'moved', 'gone'])

/** The refusal of a drag whose ends the pointer cannot reach, naming both places. */
function unreachableDrag(
  gesture: Extract<ResolvedExtensionGesture, { kind: 'drag' }>,
  places: Extract<DragPlaces, { ready: false }>,
  pageSize: PageSize | undefined,
): StudyError {
  const at = ({ x, y }: PagePoint): string =>
    `${Math.round(x)}, ${Math.round(y)}`
  if (places.reason === 'not-seen-at-once')
    return gestureRefusal(
      gesture,
      `its two ends cannot be seen at once, and a drag does not scroll. With ${gesture.to} in sight, ${gesture.selector} is at ${at(places.start)} and ${gesture.to} at ${at(places.end)}, and the page shows ${places.view.width} × ${places.view.height}. Choose two elements that stand nearer to each other.`,
      places.reason,
    )
  const selector = places.about === 'start' ? gesture.selector : gesture.to
  return gestureRefusal(
    gesture,
    unreached(selector, places.reason, pageSize),
    places.reason,
  )
}

/** The point on the way from one place to another, `part` of it done. */
const onTheWay = (from: PagePoint, to: PagePoint, part: number): PagePoint => ({
  x: from.x + (to.x - from.x) * part,
  y: from.y + (to.y - from.y) * part,
})

/** One drag under way: what it was looked at with, and how far it has come. */
class ExtensionDrag implements PreparedExtensionGesture {
  /** The data of the page's own drag, once Chrome handed it over. */
  private dragData: unknown
  private tellDragData: () => void = () => undefined
  private readonly dragDataCame = new Promise<void>((resolve) => {
    this.tellDragData = resolve
  })
  private hasSentAll = false

  constructor(
    private readonly surface: ExtensionGestureSurface,
    private readonly gesture: Extract<
      ResolvedExtensionGesture,
      { kind: 'drag' }
    >,
    private readonly page: GesturePage,
    private readonly watchId: string,
    private readonly start: PagePoint,
    private readonly end: PagePoint,
  ) {}

  isAllSent(): boolean {
    return this.hasSentAll
  }

  async send(): Promise<string | undefined> {
    const stopListening = this.surface.onDragIntercepted((data) => {
      // A drag has one set of data; the first is the page's.
      this.dragData ??= data
      this.tellDragData()
    })
    try {
      await this.surface.send('Input.setInterceptDrags', { enabled: true })
      const lifted = await this.lift()
      const way = (await this.isPagesOwnDrag())
        ? await this.dropData()
        : await this.followPointer(lifted)
      const note = await gestureFindingsOf(
        this.surface,
        this.gesture,
        () => this.page.endWatch(this.watchId),
        way,
      )
      // A later click on the page drags as the browser has it; a page that is gone needs nothing taken back.
      await this.surface
        .send('Input.setInterceptDrags', { enabled: false })
        .catch((error: unknown) => {
          if (error instanceof StudyError) throw error
        })
      return note
    } finally {
      stopListening()
    }
  }

  /** Sends one input of the drag, once nothing of the run is paused. */
  private async input(send: () => Promise<unknown>): Promise<void> {
    await this.surface.untilRunning()
    await send()
  }

  private move(point: PagePoint): Promise<void> {
    return this.input(() =>
      sendMouse(this.surface, 'mouseMoved', point, 'left'),
    )
  }

  /** Takes hold of the element and goes so far that the page or a library takes it for a drag. @returns Where the pointer stands then. */
  private async lift(): Promise<PagePoint> {
    const { start, end, surface } = this
    await this.input(() => sendMouse(surface, 'mouseMoved', start, 'none'))
    await this.input(() => sendMouse(surface, 'mousePressed', start, 'left'))
    const distancePx = Math.hypot(end.x - start.x, end.y - start.y)
    // A nearer end is passed by for a moment: half of a short way would be no drag for most pages.
    const lifted = onTheWay(start, end, EXTENSION_DRAG_LIFT_PX / distancePx)
    for (let move = 1; move <= EXTENSION_DRAG_LIFT_MOVES; move += 1)
      await this.move(onTheWay(start, lifted, move / EXTENSION_DRAG_LIFT_MOVES))
    return lifted
  }

  /**
   * Decides the way of the drag: with the browser's drag events once the page let its own drag begin, else with the pointer.
   * Chrome hands the data over a moment after the move that began the drag, so a drag that the page let begin is waited for.
   * @throws The partial failure when the page's drag began and Chrome hands nothing over.
   */
  private async isPagesOwnDrag(): Promise<boolean> {
    await this.surface.untilRunning()
    const events = await this.page.readWatch(this.watchId)
    if (this.dragData !== undefined) return true
    const isBegun = events.some(
      ({ name, isPrevented }) => name === 'dragstart' && !isPrevented,
    )
    if (!isBegun) return false
    await withPausableDeadline(
      this.dragDataCame,
      this.surface.pauseState,
      EXTENSION_DRAG_DATA_BOUND_MS,
      'the data of the drag',
    ).catch(() => {
      throw partialGesture(
        this.gesture,
        'the page began its drag, but the browser did not hand over what is dragged, so nothing was let go.',
        'drag-data-missing',
      )
    })
    return true
  }

  /** Asks where the target stands against the end of the drag, or the element that was found in its place. */
  private async placeOfTarget(standInId?: string) {
    return targetPlaceSchema.parse(
      await this.page.ask(
        this.watchId,
        'function(x, y, standIn) { return this.targetPlace(x, y, standIn) }',
        [
          { value: this.end.x },
          { value: this.end.y },
          standInId === undefined ? {} : { objectId: standInId },
        ],
      ),
    )
  }

  /** Looks what the drag is let go on. @throws The partial failure when the page took the target away: what stands there instead is not what was declared. */
  private async lookAtEnd(): Promise<DragEnding> {
    await this.surface.untilRunning()
    const isOverFrame = await this.page.isFrameAt(this.watchId, this.end)
    const place = await this.placeOfTarget()
    // A target that only moved made room, as a list does under a dragged entry: a hand lets go there too.
    if (place !== 'gone') return { targetPlace: place, isOverFrame }
    // A list that draws its rows anew has another element there under the same selector: a hand does not see the difference.
    const standInId = await this.page.findNow(this.gesture.to)
    if (
      standInId !== undefined &&
      (await this.placeOfTarget(standInId)) === 'there'
    )
      return { targetPlace: 'there', isTargetDrawnAnew: true, isOverFrame }
    throw partialGesture(
      this.gesture,
      `the page took the target (${this.gesture.to}) away while it was dragged over, so nothing was let go.`,
      'drag-target-gone',
    )
  }

  /** Goes on with the browser's own drag events; the page hears no release of the button, as in a drag by hand. */
  private async dropData(): Promise<DragEnding> {
    const { surface, end, dragData } = this
    const dispatch = (type: 'dragEnter' | 'dragOver' | 'drop' | 'dragCancel') =>
      surface.send('Input.dispatchDragEvent', { type, ...end, data: dragData })
    // Over the target twice, as a hand that comes to rest: a page can prepare its place at the first.
    for (const type of ['dragEnter', 'dragOver', 'dragOver'] as const)
      await this.input(() => dispatch(type))
    const ending = await this.lookAtEnd()
    await surface.untilRunning()
    this.hasSentAll = true
    await dispatch('drop')
    return {
      ...ending,
      endsWith: 'drop',
      isDragendLate: await this.giveLostDragend(() => dispatch('dragCancel')),
    }
  }

  /**
   * Has the page get its `dragend` when a stop in `drop` cost it that event: Chrome sends it at once behind the drop, and a page that a debugger holds there drops it (measured, 20 of 20); one that shows a dialog there gets it afterwards.
   * It looks only between two turns of the page, since the run can hear of the stop later than the page stands in it, and an event sent into the stop is lost like the first one. Once the page has had its turn behind a stop, the run has heard of that stop.
   * Without a stop nothing is sent: the browser's own event is only late then, or the page hides it, and the end of the watch says what was seen.
   * @param cancel - Tells the browser that the drag is over; sent once at most.
   * @returns Whether the page got it only so, which has it read `dropEffect` none.
   */
  private async giveLostDragend(
    cancel: () => Promise<unknown>,
  ): Promise<boolean> {
    const { pauseState } = this.surface
    let hasStopped = pauseState.isPaused()
    const stopListening = pauseState.onChange(() => {
      hasStopped ||= pauseState.isPaused()
    })
    try {
      let hasDropped = false
      let hasCancelled = false
      for (let look = 0; look < EXTENSION_DRAG_END_LOOKS; look += 1) {
        await this.surface.untilRunning()
        const events = await this.page
          .readWatchAfterTurn(this.watchId)
          .catch((error: unknown) => {
            if (error instanceof StudyError) throw error
            // The page is gone: the end of the watch says so.
            return undefined
          })
        if (events === undefined) return false
        if (events.some(({ name }) => name === 'dragend')) return hasCancelled
        // The browser's own event stands right behind the drop, so one that a second look misses is lost.
        // Never into a stop: one that came during this look is waited for, and the page is looked at again.
        if (
          hasDropped &&
          hasStopped &&
          !hasCancelled &&
          !pauseState.isPaused()
        ) {
          hasCancelled = true
          await cancel()
        }
        hasDropped = events.some(({ name }) => name === 'drop')
        await this.surface.sleep(EXTENSION_DRAG_MOVE_INTERVAL_MS)
      }
      return false
    } finally {
      stopListening()
    }
  }

  /** @throws The partial failure when the browser's own drag began after all: a release would be the end of two drags at once. */
  private assertPointerAlone(): void {
    if (this.dragData === undefined) return
    throw partialGesture(
      this.gesture,
      'the page began a drag of the browser only on the way, so nothing was let go.',
      'drag-began-late',
    )
  }

  /** Goes on with the pointer alone, for a page that follows it by itself. */
  private async followPointer(from: PagePoint): Promise<DragEnding> {
    const { surface, end } = this
    for (let move = 1; move <= EXTENSION_DRAG_POINTER_MOVES; move += 1) {
      await this.move(onTheWay(from, end, move / EXTENSION_DRAG_POINTER_MOVES))
      this.assertPointerAlone()
      await surface.sleep(EXTENSION_DRAG_MOVE_INTERVAL_MS)
    }
    // Once more at the end: a page that reads the pointer's way sees it at rest.
    await this.move(end)
    const ending = await this.lookAtEnd()
    await surface.untilRunning()
    this.assertPointerAlone()
    this.hasSentAll = true
    await sendMouse(surface, 'mouseReleased', end, 'left')
    return { ...ending, endsWith: 'pointerup' }
  }
}

/**
 * Looks at both ends of a drag, brings them on the screen and sets the watch; nothing is sent yet.
 * Called by {@link prepareExtensionGesture}.
 * @param gesture - The declared drag.
 * @param surface - How to reach the surface.
 * @returns The drag, to be sent once.
 * @throws The refusal of a drag that cannot be made as the page stands.
 * @example const drag = await prepareDrag(action, surface)
 */
export async function prepareDrag(
  gesture: Extract<ResolvedExtensionGesture, { kind: 'drag' }>,
  surface: ExtensionGestureSurface,
): Promise<PreparedExtensionGesture> {
  const page = await GesturePage.open(surface)
  const startId = await page.find(gesture.selector)
  const targetId = await page.find(gesture.to)
  const places = dragPlacesSchema.parse(
    await page.ask(
      startId,
      `function(to) { return (${locateDragInPage.toString()})(this, to, ${locateClickCentre.toString()}) }`,
      [{ objectId: targetId }],
    ),
  )
  if (!places.ready) throw unreachableDrag(gesture, places, surface.pageSize)
  const { start, end } = places
  if (
    Math.hypot(end.x - start.x, end.y - start.y) < EXTENSION_DRAG_SAME_PLACE_PX
  )
    throw gestureRefusal(
      gesture,
      `${gesture.selector} and ${gesture.to} have their middle at the same place, so nothing would move.`,
      'same-place',
    )
  const watchId = await page.watch(
    startId,
    targetId,
    ['pointerdown', 'dragstart', 'drop', 'dragend', 'pointerup'],
    { from: gesture.selector, to: gesture.to },
  )
  return new ExtensionDrag(surface, gesture, page, watchId, start, end)
}
