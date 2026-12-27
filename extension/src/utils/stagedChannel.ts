import type { OutputPiece } from './movePieces'
import { TrackedStage, type TextStage } from './trackedStage'

/**
 * The stages of one output channel in their order, with where each part of its text came from.
 * Used by {@link ArrivalOrderedOutput}, one for standard output and one for standard error.
 * @example
 * const channel = new StagedChannel<number>([() => createOutputRedactor()])
 * channel.read(1, 'ready\n') // => [{ origin: 1, text: 'ready\n' }]
 */
export class StagedChannel<Origin> {
  private readonly stages: readonly TrackedStage<Origin>[]

  constructor(stages: readonly (() => TextStage)[]) {
    this.stages = stages.map((create) => new TrackedStage<Origin>(create))
  }

  /** Reads a text and returns the parts that may be shown now. @example channel.read(chunk, 'ready\n') */
  read(origin: Origin, text: string): OutputPiece<Origin>[] {
    return this.passOn([{ origin, text }], 0)
  }

  /** Lets go what the stages can word without more text. @example channel.releaseNow() */
  releaseNow(): OutputPiece<Origin>[] {
    return this.stages.flatMap((stage, index) =>
      this.passOn(stage.releaseNow(), index + 1),
    )
  }

  /** Ends the channel: each stage gives out what it still holds, through the stages behind it. @example channel.end() */
  end(): OutputPiece<Origin>[] {
    return this.stages.flatMap((stage, index) =>
      this.passOn(stage.end(), index + 1),
    )
  }

  /** The text of one origin that some stage still holds. @example channel.waitingOf(chunk) // => '' once all of it may be shown */
  waitingOf(origin: Origin): string {
    // What a later stage holds was printed before what an earlier one does.
    return this.stages
      .map((stage) => stage.waitingOf(origin))
      .reverse()
      .join('')
  }

  /** Sends parts through the stages from one on. */
  private passOn(
    pieces: OutputPiece<Origin>[],
    from: number,
  ): OutputPiece<Origin>[] {
    let passing = pieces
    this.stages.forEach((stage, index) => {
      if (index >= from) passing = stage.write(passing)
    })
    return passing
  }
}
