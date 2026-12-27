import { movePieces, type OutputPiece } from './movePieces'

/** One stage a channel's text goes through before it may be shown: it hides something, and keeps an ending back that more text may complete. */
export type TextStage = {
  /** Returns the text that may go on now. */
  write(text: string): string
  /** The text that waits in the stage. */
  waiting(): string
  /** Lets go what waits without more text, where the stage can word it safely. */
  releaseNow?(): string
  /** Ends the channel: returns what is left. */
  end(): string
}

/** Cuts a list of parts at a length of their text. */
function cutPieces<Origin>(
  pieces: readonly OutputPiece<Origin>[],
  length: number,
): [OutputPiece<Origin>[], OutputPiece<Origin>[]] {
  const before: OutputPiece<Origin>[] = []
  const behind: OutputPiece<Origin>[] = []
  let left = length
  for (const { origin, text } of pieces) {
    const cut = Math.min(left, text.length)
    if (cut > 0) before.push({ origin, text: text.slice(0, cut) })
    if (cut < text.length) behind.push({ origin, text: text.slice(cut) })
    left -= cut
  }
  return [before, behind]
}

/**
 * A stage that knows where each part of its text came from.
 *
 * Why it exists: a stage takes plain text and keeps an ending back, so what it gives out may stem from an earlier write. This follows every part through it, whatever the stage does to the text, and needs no change of its rules. Used by {@link StagedChannel}, one for each stage of a channel.
 * @example
 * const stage = new TrackedStage<number>(() => createOutputRedactor())
 * stage.write([{ origin: 1, text: 'on port 41' }]) // => [{ origin: 1, text: 'on port ' }]
 * stage.write([{ origin: 2, text: '00\n' }]) // => [{ origin: 1, text: '41' }, { origin: 2, text: '00\n' }]
 */
export class TrackedStage<Origin> {
  /** The parts of what waits in the stage. */
  private waitingPieces: readonly OutputPiece<Origin>[] = []
  private readonly stage: TextStage

  constructor(private readonly create: () => TextStage) {
    this.stage = create()
  }

  /** Reads parts and returns those that may go on. @example stage.write([{ origin: 1, text: 'ready\n' }]) */
  write(pieces: readonly OutputPiece<Origin>[]): OutputPiece<Origin>[] {
    if (pieces.length === 0) return []
    return this.follow(
      pieces,
      this.stage.write(pieces.map(({ text }) => text).join('')),
      () => '',
    )
  }

  /** Lets go what waits, where the stage can. @example stage.releaseNow() // => [] for a stage that only more text can settle */
  releaseNow(): OutputPiece<Origin>[] {
    if (this.waitingPieces.length === 0 || !this.stage.releaseNow) return []
    const releaseNow = (stage: TextStage): string => stage.releaseNow?.() ?? ''
    return this.follow([], releaseNow(this.stage), releaseNow)
  }

  /** Ends the channel and returns what is left. @example stage.end() */
  end(): OutputPiece<Origin>[] {
    return this.follow([], this.stage.end(), (stage) => stage.end())
  }

  /** The text of one origin that waits here. @example stage.waitingOf(1) // => '41' */
  waitingOf(origin: Origin): string {
    return this.waitingPieces
      .filter((piece) => piece.origin === origin)
      .map(({ text }) => text)
      .join('')
  }

  /**
   * Finds the parts of what came out and of what waits now.
   * @param added - The parts that went in.
   * @param released - What the stage gave out.
   * @param step - What the stage did beyond reading, done again to a part that is read alone.
   */
  private follow(
    added: readonly OutputPiece<Origin>[],
    released: string,
    step: (stage: TextStage) => string,
  ): OutputPiece<Origin>[] {
    const moved = movePieces(
      [...this.waitingPieces, ...added],
      released + this.stage.waiting(),
      (rest) => {
        const alone = this.create()
        return alone.write(rest) + step(alone) + alone.waiting()
      },
    )
    const [out, waiting] = cutPieces(moved, released.length)
    this.waitingPieces = waiting
    return out
  }
}
