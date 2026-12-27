/** One channel's streaming known-value masker: feed text to `write`, settle held text with `release`, `drop` or `end`. */
export type ValueMaskStage = {
  /** Returns the text, known values masked, that is settled and safe to publish now. */
  write(text: string): string
  /** Re-runs the held text through the current mask and holdback; returns what is settled now (nothing under an infinite holdback). */
  release(): string
  /** The masked text that waits, because a known value may still continue in the next chunk. */
  waiting(): string
  /** Publishes what waits without more output, an ending that starts a known value masked with it; nothing under an infinite holdback. What a silent channel's timer does, for a caller that keeps the time itself. */
  releaseNow(): string
  /** Discards the held text and reports its UTF-8 byte count through `onWithheld` of a {@link KnownValueMask} when it is not empty. */
  drop(): void
  /** Ends the channel: the held text is returned masked under a finite holdback, dropped (and reported) under an infinite one. */
  end(): string
}
