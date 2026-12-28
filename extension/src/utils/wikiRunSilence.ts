import {
  WIKI_RUN_SLEEP_GAP_MS,
  WIKI_RUN_TOTAL_LIMIT_MS,
  WIKI_UPDATE_WATCH_POLL_MS,
} from '../constants'

/** Which of the two limits an LLM Wiki run passed: nothing was written for too long, or the run as a whole took too long. */
type PassedWikiRunLimit = 'silence' | 'total'

/** What one run's silence is told from. */
type WikiRunSilence = {
  /** Notes that the agent wrote something just now. */
  noteOutput: () => void
  /** The time until the next look is due: the usual one, or less when a limit can pass sooner. */
  nextLookMs: () => number
  /** Looks at the run and names the limit that passed; `undefined` while the run may go on. */
  passedLimit: () => Promise<PassedWikiRunLimit | undefined>
}

/**
 * Tells whether an LLM Wiki generation or update still works, from what it writes, so a run ends when it stands still and not because its project is large.
 *
 * Why the files are read only at the limit: walking two folders costs more than a look at the Wiki, and a run that wrote something a moment ago needs none. Why sleep does not count: an agent stands still with its computer, and a learner who closes the lid would find the run ended.
 * Called by {@link runCursorWikiUpdate}, which notes each output of its agent, and by {@link waitForWikiPublish} for a chat, whose output Codebook does not see.
 *
 * @param options.silenceMs - How long nothing may be written ({@link WIKI_RUN_SILENCE_LIMIT_MS}).
 * @param options.readLastWriteMs - Reads when the run last wrote a file ({@link lastWikiRunWriteMs}), given the time of this clock; one that fails counts as no file.
 * @param options.now - The clock in milliseconds; tests pass a manual one.
 * @returns The run's silence, counted from now. Its looks have to come more often than {@link WIKI_RUN_SLEEP_GAP_MS}.
 * @example
 * const silence = wikiRunSilence({ silenceMs: 1_200_000, readLastWriteMs })
 * await silence.passedLimit() // => 'silence' once neither output nor a file came for 20 minutes
 */
export function wikiRunSilence(options: {
  silenceMs: number
  readLastWriteMs?: (nowMs: number) => Promise<number>
  now?: () => number
}): WikiRunSilence {
  const { silenceMs, readLastWriteMs, now = Date.now } = options
  let startedAtMs = now()
  let lastWriteMs = startedAtMs
  let lastLookMs = startedAtMs
  const isSilent = (): boolean => now() - lastWriteMs >= silenceMs
  return {
    noteOutput: (): void => {
      lastWriteMs = now()
    },
    nextLookMs: () =>
      Math.min(
        WIKI_UPDATE_WATCH_POLL_MS,
        Math.max(1, lastWriteMs + silenceMs - now()),
      ),
    passedLimit: async () => {
      const sinceLastLookMs = now() - lastLookMs
      lastLookMs = now()
      if (sinceLastLookMs > WIKI_RUN_SLEEP_GAP_MS) {
        startedAtMs += sinceLastLookMs
        lastWriteMs = now()
      }
      if (now() - startedAtMs >= WIKI_RUN_TOTAL_LIMIT_MS) return 'total'
      if (!isSilent()) return undefined
      const writtenAtMs = (await readLastWriteMs?.(now()).catch(() => 0)) ?? 0
      // The clock that dated the file may be a little ahead of this one.
      lastWriteMs = Math.max(lastWriteMs, Math.min(writtenAtMs, now()))
      return isSilent() ? 'silence' : undefined
    },
  }
}
