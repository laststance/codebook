import type { RootHoldTimer } from '../../utils/createRootHidingStage'

/** A manual timer: `fire` runs the scheduled callback; `released` collects timed-release texts. Used by the tests of the stages that hold output back. */
export function manualTimer(): {
  timer: RootHoldTimer
  fire(): void
  released: string[]
} {
  let pending: (() => void) | undefined
  const released: string[] = []
  return {
    timer: {
      holdMs: 1_000,
      schedule: (callback) => {
        pending = callback
        return (): void => {
          pending = undefined
        }
      },
      release: (text): void => {
        released.push(text)
      },
    },
    fire: (): void => pending?.(),
    released,
  }
}
