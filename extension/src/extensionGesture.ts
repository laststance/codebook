import { z } from 'zod'

import type { ResolvedExtensionGesture } from './chromeExtensionContracts'
import { prepareDrag } from './extensionDrag'
import {
  gestureFindingsOf,
  GesturePage,
  gestureRefusal,
  sendMouse,
  unreached,
  type ExtensionGestureSurface,
  type PreparedExtensionGesture,
} from './extensionGesturePage'
import { locateClickCentre } from './utils/locateClickCentre'

const centreSchema = z.discriminatedUnion('ready', [
  z.object({ ready: z.literal(true), x: z.number(), y: z.number() }),
  z.object({ ready: z.literal(false), reason: z.string() }),
])
/** Tells the gestures from the other actions. @example isExtensionGesture({ index: 1, title: 'Menu', kind: 'contextmenu', selector: '#tea', inputs: [] }) // => true */
export function isExtensionGesture<Action extends { kind: string }>(
  action: Action,
): action is Action & ResolvedExtensionGesture {
  return action.kind === 'contextmenu' || action.kind === 'drag'
}

/** Looks where a right click lands. @throws The refusal when nothing of the element can be reached. */
async function prepareRightClick(
  gesture: Extract<ResolvedExtensionGesture, { kind: 'contextmenu' }>,
  surface: ExtensionGestureSurface,
): Promise<PreparedExtensionGesture> {
  const page = await GesturePage.open(surface)
  const elementId = await page.find(gesture.selector)
  const centre = centreSchema.parse(
    await page.ask(elementId, locateClickCentre.toString()),
  )
  if (!centre.ready)
    throw gestureRefusal(
      gesture,
      unreached(gesture.selector, centre.reason, surface.pageSize),
      centre.reason,
    )
  const isOverFrame = await page.isFrameAt(elementId, centre)
  const watchId = await page.watch(elementId, undefined, ['contextmenu'], {
    from: gesture.selector,
  })
  let isAllSent = false
  return {
    isAllSent: () => isAllSent,
    async send() {
      // A stop of another part may have opened while the element was looked for.
      await surface.untilRunning()
      await sendMouse(surface, 'mousePressed', centre, 'right')
      // On macOS the menu's handler has run by now; another system may send contextmenu only after the release.
      await surface.untilRunning()
      isAllSent = true
      await sendMouse(surface, 'mouseReleased', centre, 'right')
      return gestureFindingsOf(surface, gesture, () => page.endWatch(watchId), {
        isOverFrame,
      })
    },
  }
}

/**
 * Looks at the elements of a right click or a drag, refuses what cannot be done, and sets a watch in the page that tells afterwards what the page got.
 *
 * Why it exists: everything that can be refused is refused here, while the page has got nothing; from the first input of {@link PreparedExtensionGesture.send} on, a failure is partial.
 * Called by the extension's action executor for each such action.
 * @param gesture - The declared action.
 * @param surface - How to reach the surface.
 * @returns The gesture, to be sent once.
 * @throws {@link StudyError} `SELECTOR_NOT_FOUND`, or `INPUT_NOT_ACCEPTED` with `details.reason`; nothing was sent.
 * @example const prepared = await prepareExtensionGesture(click, surface); const notes = await prepared.send()
 */
export function prepareExtensionGesture(
  gesture: ResolvedExtensionGesture,
  surface: ExtensionGestureSurface,
): Promise<PreparedExtensionGesture> {
  return gesture.kind === 'drag'
    ? prepareDrag(gesture, surface)
    : prepareRightClick(gesture, surface)
}
