import {
  NODE_SERVER_HELD_OUTPUT_TEXT_LIMIT,
  NODE_SERVER_OUTPUT_COALESCE_MS,
  NODE_SERVER_OUTPUT_PENDING_LIMIT_BYTES,
  NODE_SERVER_OUTPUT_ROOT_HOLD_MS,
  PROCESS_OUTPUT_EVENT_LIMIT_CHARS,
  REDACTION_MASK,
} from '../constants'

import { controlSequencesOf } from './controlSequencesOf'
import { createFixedValueMaskStage } from './createFixedValueMaskStage'
import { createInspectorLineStage } from './createInspectorLineStage'
import { createKnownValueMaskStage } from './createKnownValueMaskStage'
import type { KnownValueMask } from './createKnownValueMaskStage'
import type { OutputDelivery } from './createOutputDelivery'
import { createOutputRedactor } from './createOutputRedactor'
import { createRootHidingStage } from './createRootHidingStage'
import type { RootHoldTimer } from './createRootHidingStage'
import { dropsInspectorLines } from './createStreamedOutput'
import { keepWordsWhole, wholeWordsLength } from './keepWordsWhole'
import { masksKnownSoFar } from './masksKnownSoFar'
import type { OutputPiece } from './movePieces'
import type { OutputFlow, OutputMasks, ProcessOutputEvent } from './outputFlow'
import { StagedChannel } from './stagedChannel'
import type { TextStage } from './trackedStage'

type ChannelName = ProcessOutputEvent['channel']

/** What a text shows in place of the part that is withheld. */
type Withheld = {
  /** Whether words are left out, which a mask stands for; without any, only its color codes were left. */
  hasWords: boolean
  /** The color codes of the part, which end the colors that the text before it began. */
  codes: string
}

/** One text as it came out of a pipe, or a few that were printed together. It keeps its place until all of it was shown or withheld. */
type ArrivedText = {
  channel: ChannelName
  /** When it arrived, in milliseconds since the launch; for several, when the first and the latest of them did. */
  elapsedMs: number
  lastMs: number
  /** Whether no stage has read it yet, because an answer is awaited that may name a value in it. */
  isUnread: boolean
  /** What of it may be shown and waits for what arrived before; whole words once the rest is given up. */
  shown: string
  endsLine: boolean
  /** Whether it held up others for as long as it may. */
  isOverdue: boolean
  /** Set once the rest of it is given up; whatever the stages still give out of it is left out. */
  withheld?: Withheld
}

/** Texts of one channel that were printed together and leave the queue in one turn. */
type JoinedTexts = {
  channel: ChannelName
  /** When the first and the latest of them arrived. */
  elapsedMs: number
  lastMs: number
  text: string
}

/** Whether a text that arrives now belongs to one before it of its channel: printed right behind it, and together no longer than one event. */
function isPrintedTogether(
  before: { lastMs: number },
  elapsedMs: number,
  length: number,
): boolean {
  return (
    elapsedMs - before.lastMs <= NODE_SERVER_OUTPUT_COALESCE_MS &&
    length <= PROCESS_OUTPUT_EVENT_LIMIT_CHARS
  )
}

/** What the run reports, in its place between the texts. */
type PlacedReport = { report: () => void }

/** What {@link ArrivalOrderedOutput} needs from the capture. */
type ArrivalOrderedOutputInput = {
  /** What the output hides. */
  masks: OutputMasks
  /** The values the run hides, read at call time; while its holdback is infinite, an answer is awaited that may name another one. */
  knownValues: KnownValueMask
  /** Milliseconds since the launch. */
  elapsedMs(): number
  schedule: RootHoldTimer['schedule']
  delivery: OutputDelivery
}

/**
 * Lists the stages of a channel in their order: the launch's fixed values, the inspector's own lines, the private roots, the run's values, the shapes of credentials. None keeps a time of its own.
 * Called by {@link ArrivalOrderedOutput} for each channel; every maker gives a fresh stage, so a text can also be read alone.
 * @example stageMakersOf('stdout', masks, knownValues).map((create) => create())
 */
function stageMakersOf(
  channel: ChannelName,
  masks: OutputMasks,
  knownValues: KnownValueMask,
): (() => TextStage)[] {
  const { fixedValues, privateRoots } = masks
  const makers: (() => TextStage)[] = []
  if (fixedValues) {
    const values = new Set(fixedValues)
    makers.push(() => createFixedValueMaskStage(values))
  }
  if (dropsInspectorLines(channel, masks)) makers.push(createInspectorLineStage)
  if (privateRoots) makers.push(() => createRootHidingStage(privateRoots))
  // A text that waits for an answer waits before the stages, so this one holds back for the values the run knows already.
  const knownSoFar = masksKnownSoFar(knownValues)
  makers.push(() => createKnownValueMaskStage(knownSoFar), createOutputRedactor)
  return makers
}

function isReport(entry: ArrivedText | PlacedReport): entry is PlacedReport {
  return 'report' in entry
}

/**
 * The masks that stand right before the next text, one for each channel at most, so that one mask stands for all that was withheld around it.
 * Read by {@link ArrivalOrderedOutput} for each entry that leaves its queue.
 */
class StandingMasks {
  /** For each channel with a mask right before the next text: whether the withheld text it stands for ended its line. */
  private readonly lineIsOver = new Map<ChannelName, boolean>()

  /** Something else is shown now, so the next withheld text needs a mask of its own. @example masks.clear() */
  clear(): void {
    this.lineIsOver.clear()
  }

  /**
   * Gives what a withheld text shows: its mask unless one stands for it already, its color codes, and its line end, so whatever is shown behind it stands on the line it was printed on.
   * @example masks.wordsFor(text) // => '[masked]\n', then '' for the next withheld line
   */
  wordsFor({ channel, endsLine }: ArrivedText, withheld: Withheld): string {
    if (!withheld.hasWords) return withheld.codes
    const wasLineOver = this.lineIsOver.get(channel)
    this.lineIsOver.set(channel, endsLine)
    // A mask whose line is over does not stand for the beginning of another line.
    const isCovered = wasLineOver !== undefined && (endsLine || !wasLineOver)
    const lineEnd = endsLine && wasLineOver !== true ? '\n' : ''
    return `${isCovered ? '' : REDACTION_MASK}${withheld.codes}${lineEnd}`
  }
}

/** Joins the texts of a channel that are withheld next to each other to the first of them, so a server that prints on and on leaves one mask and no trail of them. Called by {@link ArrivalOrderedOutput} when it drops what waits. */
function joinWithheld(
  entries: readonly (ArrivedText | PlacedReport)[],
): (ArrivedText | PlacedReport)[] {
  const first = new Map<ChannelName, ArrivedText>()
  return entries.filter((entry) => {
    // Something is shown between what is withheld before it and behind it.
    if (isReport(entry) || !entry.withheld || entry.shown !== '') first.clear()
    if (isReport(entry) || !entry.withheld) return true
    const before = first.get(entry.channel)
    if (!before) {
      first.set(entry.channel, entry)
      return true
    }
    before.withheld = joinedWithheld(before.withheld, entry.withheld)
    before.endsLine = entry.endsLine
    return false
  })
}

/** What two withheld texts show together: one mask when either holds words, and the color codes of both. */
function joinedWithheld(
  before: Withheld | undefined,
  behind: Withheld,
): Withheld {
  if (!before) return behind
  return {
    hasWords: before.hasWords || behind.hasWords,
    codes: before.codes + behind.codes,
  }
}

/**
 * The output of a process whose run hides values, in the order and with the times it arrived in, and with the run's own reports in their place between it.
 *
 * Why it exists: masks keep text back, each channel for itself and up to the answer that names a value; given out as each channel got ready, an error stood behind the answer it caused. Here every text gets its time and its place when it arrives, on either channel. Both channels share one queue, and only its settled front leaves it. What a mask puts in place of several texts belongs to the first of them ({@link TrackedStage}).
 * A text that arrives while an answer is awaited waits for that answer, also when the process ended meanwhile: the run says what becomes of it. Any other text holds up what arrived after it for {@link NODE_SERVER_OUTPUT_ROOT_HOLD_MS} at most: then a mask takes the place of what still cannot be judged, and that part is never shown later. A word belongs to the text it began in ({@link keepWordsWhole}). What is withheld never joins a text that is shown: that one ends before any stage reads the withheld one ({@link closeTexts}). Two pipes give the order of arrival, not that of printing: it can differ for lines printed on both within one moment.
 * Created by {@link captureProcessOutput} when its caller asks for the order of arrival; the output of other runs goes on as each channel gets ready ({@link createStreamedOutput}).
 * @example
 * const output = new ArrivalOrderedOutput({ masks, knownValues, elapsedMs, schedule, delivery })
 * output.channel('stderr').write('cannot save\n')
 * output.report(() => history.response(…)) // written behind the line, however long the line waits
 */
export class ArrivalOrderedOutput implements OutputFlow {
  /** The texts and reports that wait, in the order they arrived. */
  private waiting: (ArrivedText | PlacedReport)[] = []
  /** What no stage has read yet, in the order it arrived. */
  private unread: OutputPiece<ArrivedText>[] = []
  private unreadBytes = 0
  /** The size of all {@link ArrivedText.shown} together. */
  private shownBytes = 0
  private readonly channels = new Map<ChannelName, StagedChannel<ArrivedText>>()
  /** The channels that are over and whose stages still wait for a text no stage has read. */
  private readonly ending = new Set<ChannelName>()
  /** For each channel, the withheld text whose last word may go on in the next one. */
  private readonly openWords = new Map<ChannelName, ArrivedText>()
  private readonly masks = new StandingMasks()
  /** What left the queue in this turn and was not handed over yet. */
  private joined?: JoinedTexts
  /** The timer that ends the wait for the text at the front. */
  private timeLimit?: { text: ArrivedText; cancel: () => void }
  private isDraining = false

  constructor(private readonly input: ArrivalOrderedOutputInput) {}

  channel(name: ChannelName): ReturnType<OutputFlow['channel']> {
    const stages = new StagedChannel<ArrivedText>(
      stageMakersOf(name, this.input.masks, this.input.knownValues),
    )
    this.channels.set(name, stages)
    return {
      write: (text): void => this.arrive(name, text),
      end: (): void => this.endChannel(name),
    }
  }

  report(report: () => void): void {
    if (this.waiting.length === 0) {
      report()
      return
    }
    this.waiting.push({ report })
    this.drain()
  }

  release(): void {
    this.readUnread()
    this.endReadChannels()
    this.drain()
  }

  drop(): void {
    this.withholdUnread()
    this.endReadChannels()
    this.waiting = joinWithheld(this.waiting)
    this.drain()
  }

  /** Gives a text its time and its place. */
  private arrive(channel: ChannelName, text: string): void {
    if (text === '') return
    const elapsedMs = this.input.elapsedMs()
    if (!this.continueLast(channel, text, elapsedMs)) {
      const arrived: ArrivedText = {
        channel,
        elapsedMs,
        lastMs: elapsedMs,
        isUnread: true,
        shown: '',
        endsLine: text.endsWith('\n'),
        isOverdue: false,
      }
      this.waiting.push(arrived)
      this.unread.push(...this.partsOf(arrived, text))
    }
    this.unreadBytes += Buffer.byteLength(text)
    this.readUnread()
    // What waits is handed over at once later, so all of it together stays within what a delivery takes.
    if (
      this.unreadBytes + this.shownBytes >
        NODE_SERVER_OUTPUT_PENDING_LIMIT_BYTES ||
      this.unread.length > NODE_SERVER_HELD_OUTPUT_TEXT_LIMIT
    )
      this.drop()
    this.drain()
  }

  /** Adds a text to the one before it when both wait for the same answer and were printed together, as {@link join} would do once the answer is there: a server that prints thousands of lines meanwhile then fills neither the memory nor {@link NODE_SERVER_HELD_OUTPUT_TEXT_LIMIT}. @returns Whether it did. */
  private continueLast(
    channel: ChannelName,
    text: string,
    elapsedMs: number,
  ): boolean {
    const last = this.waiting.at(-1)
    const piece = this.unread.at(-1)
    // The text at the end of the queue is still unread when the last piece is a part of it.
    if (!last || isReport(last) || piece?.origin !== last) return false
    // The rest of a withheld word would have to be split off first.
    if (last.channel !== channel || this.openWords.has(channel)) return false
    if (!isPrintedTogether(last, elapsedMs, piece.text.length + text.length))
      return false
    piece.text += text
    last.lastMs = elapsedMs
    last.endsLine = text.endsWith('\n')
    return true
  }

  /** Splits off the end of a word whose beginning was withheld: nobody can tell any more whether the whole word is a value to hide, so it counts to the withheld text. */
  private partsOf(
    arrived: ArrivedText,
    text: string,
  ): OutputPiece<ArrivedText>[] {
    const withheld = this.openWords.get(arrived.channel)
    if (!withheld) return [{ origin: arrived, text }]
    const wordEnd = text.search(/\s|$/)
    // The word may go on in the text after this one.
    if (wordEnd < text.length) this.openWords.delete(arrived.channel)
    return [
      { origin: withheld, text: text.slice(0, wordEnd) },
      { origin: arrived, text: text.slice(wordEnd) },
    ]
  }

  /** Whether an answer is awaited that may name a value to mask, so no text that arrives now can be judged yet. */
  private isAnswerAwaited(): boolean {
    return this.input.knownValues.holdback() === Number.POSITIVE_INFINITY
  }

  /** Lets the stages read what waited for an answer, text by text; nothing while one is awaited. */
  private readUnread(): void {
    if (this.isAnswerAwaited()) return
    const pieces = this.unread
    this.unread = []
    this.unreadBytes = 0
    for (const piece of pieces) this.read(piece)
  }

  private read({ origin, text }: OutputPiece<ArrivedText>): void {
    origin.isUnread = false
    this.take(this.stagesOf(origin).read(origin, text))
  }

  /** Withholds the texts that wait for an answer. The stages read them all the same, so a value they know stays hidden where only its beginning was withheld. */
  private withholdUnread(): void {
    const pieces = this.unread
    const bytes = this.unreadBytes
    this.unread = []
    this.unreadBytes = 0
    for (const channel of new Set(pieces.map(({ origin }) => origin.channel)))
      this.closeTexts(channel)
    for (const piece of pieces) {
      const { origin, text } = piece
      origin.withheld = { hasWords: true, codes: '' }
      if (/\s$/.test(text)) this.openWords.delete(origin.channel)
      else this.openWords.set(origin.channel, origin)
      this.read(piece)
    }
    this.reportWithheld(bytes)
  }

  /**
   * Ends every text of a channel that may be shown, right before its stages read one that is withheld.
   *
   * Why it exists: a stage joins what it reads to what it still holds. A word, a mask or a folder that began in a text to show would take the withheld text behind it along, and with it a session nobody named. So each of these texts gives out what can be judged by now, and its unfinished rest is withheld too: from here on nothing the stages give out belongs to a text that is shown. Called by {@link withholdUnread}, for a run whose sign-in ended without its answer and for more output than a wait may hold.
   * @param channel - The channel whose stages read a withheld text next.
   */
  private closeTexts(channel: ChannelName): void {
    const open = this.waiting.filter(
      (entry): entry is ArrivedText =>
        !isReport(entry) &&
        entry.channel === channel &&
        !entry.isUnread &&
        !entry.withheld,
    )
    this.take(this.stagesOf({ channel }).releaseNow())
    for (const text of open) if (!this.isSettled(text)) this.giveUp(text)
  }

  /** A channel is over. What of it waits for an answer goes on waiting: the run ends that wait, and its last words may be what a server says before it dies. */
  private endChannel(name: ChannelName): void {
    this.ending.add(name)
    this.readUnread()
    this.endReadChannels()
    this.drain()
  }

  /** Lets the stages of each channel that is over give out what they hold, once they have read all of it: no more text comes. */
  private endReadChannels(): void {
    for (const name of [...this.ending]) {
      if (this.unread.some(({ origin }) => origin.channel === name)) continue
      this.ending.delete(name)
      this.take(this.stagesOf({ channel: name }).end())
    }
  }

  private stagesOf({
    channel,
  }: Pick<ArrivedText, 'channel'>): StagedChannel<ArrivedText> {
    const stages = this.channels.get(channel)
    if (!stages) throw new Error(`The ${channel} channel was not opened.`)
    return stages
  }

  /** Notes which part of each text may be shown now. */
  private take(pieces: readonly OutputPiece<ArrivedText>[]): void {
    for (const { origin, text } of keepWordsWhole(pieces)) {
      // A mask stands in the place of this one already.
      if (origin.withheld) continue
      origin.shown += text
      this.shownBytes += Buffer.byteLength(text)
    }
  }

  /** Gives out everything up to the first text that is not settled. */
  private drain(): void {
    // A report may lead back here; the loop below goes on with what it added.
    if (this.isDraining) return
    this.isDraining = true
    try {
      while (this.leaveFront()) this.waiting.shift()
    } finally {
      this.isDraining = false
      this.handOver()
    }
    this.limitFront()
  }

  /** Gives out the entry at the front as far as it can go. @returns Whether it is over and leaves its place. */
  private leaveFront(): boolean {
    const [front] = this.waiting
    if (!front) return false
    if (isReport(front)) {
      this.masks.clear()
      this.handOver()
      this.input.delivery.attempt(front.report)
      return true
    }
    if (!front.withheld && !this.settle(front)) return false
    this.show(front, front.shown.length)
    if (front.withheld)
      this.join(front, this.masks.wordsFor(front, front.withheld))
    return true
  }

  /** Adds a text to those of this turn. What was printed together becomes one event at the time of the first, as it becomes one entry of the history: a long wait for an answer ends in no more events than it has moments. */
  private join(
    { channel, elapsedMs, lastMs }: ArrivedText,
    text: string,
  ): void {
    if (text === '') return
    const { joined } = this
    if (
      joined?.channel === channel &&
      isPrintedTogether(joined, elapsedMs, joined.text.length + text.length)
    ) {
      joined.text += text
      joined.lastMs = lastMs
      return
    }
    this.handOver()
    this.joined = { channel, elapsedMs, lastMs, text }
  }

  private handOver(): void {
    const { joined } = this
    this.joined = undefined
    if (joined)
      this.input.delivery.deliver(joined.channel, joined.text, joined.elapsedMs)
  }

  /** Shows the text at the front: whole, or once it is late as much of it as may be shown; the rest is withheld when it holds up others. @returns Whether nothing of it waits any more. */
  private settle(front: ArrivedText): boolean {
    if (!this.isSettled(front)) {
      if (!this.isLate(front)) return false
      this.take(this.stagesOf(front).releaseNow())
    }
    if (this.isSettled(front)) return true
    this.show(front, wholeWordsLength(front.shown))
    if (!this.holdsUpOthers(front)) return false
    this.giveUp(front)
    return true
  }

  /** Withholds what of a text still cannot be judged, with the beginning of its word; its whole words stay to be shown. Whatever the stages give out of it later is left out: it never appears behind its place. */
  private giveUp(text: ArrivedText): void {
    const begun = text.shown.slice(wholeWordsLength(text.shown))
    const waiting = begun + this.stagesOf(text).waitingOf(text)
    this.shownBytes -= Buffer.byteLength(begun)
    text.shown = text.shown.slice(0, text.shown.length - begun.length)
    const codes = controlSequencesOf(waiting)
    // A color code behind the line end hides nothing, and the terminal needs it.
    text.withheld = { hasWords: codes !== waiting, codes }
    this.reportWithheld(Buffer.byteLength(waiting) - Buffer.byteLength(codes))
  }

  /** Gives out the beginning of what the text at the front may show. */
  private show(front: ArrivedText, length: number): void {
    if (length === 0) return
    const shown = front.shown.slice(0, length)
    front.shown = front.shown.slice(length)
    this.shownBytes -= Buffer.byteLength(shown)
    this.masks.clear()
    this.join(front, shown)
  }

  private isSettled(text: ArrivedText): boolean {
    return !text.isUnread && this.stagesOf(text).waitingOf(text) === ''
  }

  /** Whether a text waited for as long as it may, or half of what a delivery takes at once waits behind it. One that waits for an answer is never late. */
  private isLate(text: ArrivedText): boolean {
    if (text.isUnread) return false
    return (
      text.isOverdue ||
      this.input.elapsedMs() - text.elapsedMs >=
        NODE_SERVER_OUTPUT_ROOT_HOLD_MS ||
      this.shownBytes > NODE_SERVER_OUTPUT_PENDING_LIMIT_BYTES / 2
    )
  }

  /** Whether something behind the front could leave once the front is over: a report, or a text of the other channel that waits for no answer, also when its own stages still hold it, for only the front gets a time limit. Text behind it on its own channel waits for the same reason as the front. */
  private holdsUpOthers(front: ArrivedText): boolean {
    return this.waiting.some(
      (entry) =>
        isReport(entry) || (entry.channel !== front.channel && !entry.isUnread),
    )
  }

  /** Tells the run how much of its output a mask stands for. */
  private reportWithheld(bytes: number): void {
    if (bytes > 0) this.input.knownValues.onWithheld(bytes)
  }

  /**
   * The text at the front whose time still runs: one that waits for an answer has no limit, and one whose limit was told waits on because it holds up nobody.
   * The clock is not asked here: it can pass the limit between {@link settle}, which left the text waiting, and this step, and then nobody would come back for it.
   */
  private limitedText(): ArrivedText | undefined {
    const [front] = this.waiting
    if (!front || isReport(front) || front.isUnread) return undefined
    return front.isOverdue ? undefined : front
  }

  /** Sets the timer that ends the wait for the text at the front. */
  private limitFront(): void {
    const text = this.limitedText()
    if (this.timeLimit?.text === text) return
    this.timeLimit?.cancel()
    this.timeLimit = text && { text, cancel: this.scheduleLimitOf(text) }
  }

  private scheduleLimitOf(text: ArrivedText): () => void {
    const waitedMs = this.input.elapsedMs() - text.elapsedMs
    return this.input.schedule(
      () => {
        this.timeLimit = undefined
        text.isOverdue = true
        this.drain()
      },
      Math.max(0, NODE_SERVER_OUTPUT_ROOT_HOLD_MS - waitedMs),
    )
  }
}
