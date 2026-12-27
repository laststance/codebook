import type { StopIndex } from '../domainTypes'
import type { SwiftUnattributedHits } from '../swiftTestHistorySchemas'

/**
 * Counts, for each declared stop, the hits that nothing attributes to the declared test.
 *
 * Why it exists: the live run and its history both name these hits, and neither may lose them when the run does not end by itself.
 * Kept by {@link OwnedSwiftTestRun} for the run resource and by {@link SwiftTestHistoryWriter} for the `end` entry.
 *
 * @example
 * const hits = new SwiftHitCounter()
 * hits.add(0)
 * hits.fields() // => { unattributedHits: [{ stopIndex: 0, hits: 1 }] }
 */
export class SwiftHitCounter {
  /** Hits by stop index, in the order of their first hit. */
  private readonly hits = new Map<number, number>()

  /**
   * Counts one hit.
   * @param stopIndex - The declared stop.
   */
  add(stopIndex: StopIndex): void {
    this.hits.set(stopIndex, (this.hits.get(stopIndex) ?? 0) + 1)
  }

  /**
   * Gives the counts as a field to spread.
   * @returns The counts, or no field without a hit.
   */
  fields(): { unattributedHits?: SwiftUnattributedHits } {
    return this.hits.size === 0
      ? {}
      : {
          unattributedHits: [...this.hits].map(([stopIndex, hits]) => ({
            stopIndex,
            hits,
          })),
        }
  }
}
