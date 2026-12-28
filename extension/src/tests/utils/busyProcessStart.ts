import {
  readProcessStart,
  type ProcessStartReader,
} from '../../utils/readProcessStart'

/**
 * Reads a process's start as a Mac at full load does: `ps` answers after `answersAfterMs`, so a query with a shorter bound is ended without an answer. No time passes in the test.
 * @param answersAfterMs - How long `ps` takes.
 * @returns The reader, with the real reading of the answer behind it.
 * @example await busyProcessStart(5_000)(4242, { queryTimeoutMs: 15_000 }) // => 'ps:Mon Dec 28 03:00:00 2026'; undefined within 3 s
 */
export function busyProcessStart(answersAfterMs: number): ProcessStartReader {
  return (pid, inputs) =>
    readProcessStart(pid, {
      ...inputs,
      platform: 'darwin',
      run: async (_file, _queryArguments, { timeout }) => {
        if (timeout < answersAfterMs)
          throw new Error('The query was ended at its time bound.')
        return { stdout: 'Mon Dec 28 03:00:00 2026\n' }
      },
    })
}

/**
 * Reads a process's start from a system that never answers: only the abort of its query ends the read.
 * @returns The reader, and a promise that settles once a read is under way. A read that nobody could end is refused at once, so its test fails instead of hanging.
 * @example const { readStart, asked } = hangingProcessStart()
 */
export function hangingProcessStart(): {
  readStart: ProcessStartReader
  asked: Promise<void>
} {
  let tellAsked = (): void => undefined
  const asked = new Promise<void>((resolve) => (tellAsked = resolve))
  return {
    asked,
    readStart: async (pid, inputs) => {
      if (!inputs?.signal) {
        tellAsked()
        throw new Error('Nobody can end this read.')
      }
      return readProcessStart(pid, {
        ...inputs,
        platform: 'darwin',
        run: (_file, _queryArguments, { signal }) =>
          new Promise((_resolve, reject) => {
            const end = (): void => reject(new Error('The query was ended.'))
            signal?.addEventListener('abort', end, { once: true })
            tellAsked()
          }),
      })
    },
  }
}
