import { NODE_SERVER_OUTPUT_ROOT_HOLD_MS } from '../constants'

import { createFixedValueMaskStage } from './createFixedValueMaskStage'
import { createInspectorLineStage } from './createInspectorLineStage'
import { createKnownValueMaskStage } from './createKnownValueMaskStage'
import type { OutputDelivery } from './createOutputDelivery'
import { createOutputRedactor } from './createOutputRedactor'
import { createRootHidingStage } from './createRootHidingStage'
import type { RootHoldTimer } from './createRootHidingStage'
import type { OutputFlow, OutputMasks, ProcessOutputEvent } from './outputFlow'

/** What releases or drops the text one channel holds for a known value, beside the channel itself. */
type StreamedChannel = ReturnType<OutputFlow['channel']> & {
  release(): void
  drop(): void
}

/**
 * Says whether a channel leaves the inspector's own lines out: standard error of a capture whose caller asks for it ({@link OutputMasks.dropInspectorLines}), where Node and Bun print those lines; standard output, and every channel of another caller, keeps its text as written.
 * Asked once per channel by the two ways a process's text can take ({@link createStreamedOutput}, {@link ArrivalOrderedOutput}).
 * @param channel - The channel being captured.
 * @param masks - What the capture hides.
 * @returns `true` when the channel needs a {@link createInspectorLineStage}.
 * @example dropsInspectorLines('stdout', { dropInspectorLines: true }) // => false
 */
export function dropsInspectorLines(
  channel: ProcessOutputEvent['channel'],
  masks: Pick<OutputMasks, 'dropInspectorLines'>,
): boolean {
  return Boolean(masks.dropInspectorLines) && channel === 'stderr'
}

/** Sends one channel's text through its stages; each stage that holds text for a while gets a timer of its own. */
function createStreamedChannel(
  channel: ProcessOutputEvent['channel'],
  masks: OutputMasks,
  schedule: RootHoldTimer['schedule'],
  delivery: OutputDelivery,
): StreamedChannel {
  const redactor = createOutputRedactor()
  // Set once the channel's output is finished (end or close), so a late timed release delivers nothing after the capture settled.
  let hasEnded = false
  const timerFor = (passOn: (text: string) => string): RootHoldTimer => ({
    holdMs: NODE_SERVER_OUTPUT_ROOT_HOLD_MS,
    schedule,
    // Held text released by time takes the same way as any text the stage lets go.
    release: (text): void => {
      if (!hasEnded) delivery.deliver(channel, passOn(text))
    },
  })
  const maskStage = masks.knownValues
    ? createKnownValueMaskStage(masks.knownValues, timerFor(redactor.write))
    : undefined
  /** Passes text without a private root on to the mask and the redactor. */
  const passRootHidden = (text: string): string =>
    redactor.write(maskStage ? maskStage.write(text) : text)
  const rootStage = masks.privateRoots
    ? createRootHidingStage(masks.privateRoots, timerFor(passRootHidden))
    : undefined
  // For a caller that asks, the inspector's own lines leave standard error before the root stage, the mask and the redactor see its text.
  const inspectorStage = dropsInspectorLines(channel, masks)
    ? createInspectorLineStage()
    : undefined
  // The launch's fixed values are masked before any other stage sees the text, so no event and no kept tail ever holds one.
  const fixedValueStage = masks.fixedValues
    ? createFixedValueMaskStage(new Set(masks.fixedValues))
    : undefined
  /** Passes text the inspector filter let through on to the root stage, the mask and the redactor. */
  const acceptShown = (shown: string): void => {
    // Roots are hidden over a held tail first, then known values are masked, so the secret redactor and the event split only ever see hidden, masked text.
    delivery.deliver(
      channel,
      passRootHidden(rootStage ? rootStage.write(shown) : shown),
    )
  }
  /** Lets the first two stages give out what they still hold, in front of the root stage's own end. */
  const endFilters = (): void => {
    // A fixed value's start that the fixed-value mask held can no longer be completed: it goes on as written, through the inspector filter like any text.
    const fixedTail = fixedValueStage ? fixedValueStage.end() : ''
    if (fixedTail)
      acceptShown(inspectorStage ? inspectorStage.write(fixedTail) : fixedTail)
    // The end of the unfinished last line the inspector filter held goes on like any text it let through (without the whole inspector line it may be).
    if (inspectorStage) acceptShown(inspectorStage.end())
  }
  return {
    write: (text): void => {
      const masked = fixedValueStage ? fixedValueStage.write(text) : text
      acceptShown(inspectorStage ? inspectorStage.write(masked) : masked)
    },
    end: (): void => {
      hasEnded = true
      endFilters()
      // What the root stage held back for a possible root is released, hidden, before the redactor's own end.
      const rootTail = rootStage ? rootStage.end() : ''
      // What the mask stage holds is published masked, or dropped under an infinite holdback, after the root stage's last text passed through it.
      const maskedTail = maskStage
        ? maskStage.write(rootTail) + maskStage.end()
        : rootTail
      if (rootStage || maskStage)
        delivery.deliver(channel, redactor.write(maskedTail))
      // What the redactor held back for a possibly incomplete secret is released, redacted, at the channel's end.
      delivery.deliver(channel, redactor.end())
    },
    release: (): void => {
      if (maskStage && !hasEnded)
        delivery.deliver(channel, redactor.write(maskStage.release()))
    },
    drop: () => maskStage?.drop(),
  }
}

/**
 * Sends each channel's text through its stages and hands it over as soon as they let it go, stamped with the time they do.
 *
 * Why it exists: a run that hides no value waits for nothing but a word, a line or a path that is cut in two, so its output is shown at once; each channel goes on for itself. A server run that hides values keeps the order of arrival instead ({@link ArrivalOrderedOutput}).
 * Called by {@link captureProcessOutput}, once per process.
 * @param masks - What the output hides.
 * @param schedule - Sets the timers that let go what a silent channel holds.
 * @param delivery - Takes the text that may be shown.
 * @returns The way ({@link OutputFlow}).
 * @example createStreamedOutput({ privateRoots }, scheduleWithRealTimer, delivery).channel('stdout').write('ready\n')
 */
export function createStreamedOutput(
  masks: OutputMasks,
  schedule: RootHoldTimer['schedule'],
  delivery: OutputDelivery,
): OutputFlow {
  const channels: StreamedChannel[] = []
  return {
    channel: (name) => {
      const opened = createStreamedChannel(name, masks, schedule, delivery)
      channels.push(opened)
      return opened
    },
    release: (): void => {
      for (const channel of channels) channel.release()
    },
    drop: (): void => {
      for (const channel of channels) channel.drop()
    },
    // This way keeps no order between its channels, so a report has nothing to wait for.
    report: (report): void => report(),
  }
}
