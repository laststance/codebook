/**
 * Keeps what a run reports in the order in which it happened while a stop is still being read.
 *
 * Why it exists: a stop that arrived before an answer is captured a moment after it, so the answer waits for that capture, and everything reported behind the answer waits with it. Used by the history sink for the entries it writes and by {@link HeldServerHistory} for the reports it holds, so both keep one order. Stops do not go through it: they are what the queue lets pass.
 * @example
 * const queue = new StopsFirstQueue<string>((line) => lines.push(line))
 * queue.add('answer', capture) // waits for the capture
 * queue.add('output') // stays behind the answer
 */
export class StopsFirstQueue<Item> {
  private readonly waiting: { item: Item; isReady: boolean }[] = []

  constructor(private readonly write: (item: Item) => void) {}

  /** Whether something waits, so that whatever happens now belongs behind it. @example queue.isWaiting // => false once the capture settled */
  get isWaiting(): boolean {
    return this.waiting.length > 0
  }

  /**
   * Writes an item now, or once everything before it was written and `after` settled, whatever its result.
   * @param item - The item.
   * @param after - What it waits for; nothing when left out.
   * @example queue.add('output')
   */
  add(item: Item, after?: Promise<void>): void {
    if (!after && !this.isWaiting) {
      this.write(item)
      return
    }
    const entry = { item, isReady: !after }
    this.waiting.push(entry)
    const settle = (): void => {
      entry.isReady = true
      this.writeReady()
    }
    after?.then(settle, settle)
  }

  /** Writes the items at the front whose wait is over. */
  private writeReady(): void {
    while (this.waiting[0]?.isReady) this.write(this.waiting.shift()!.item)
  }

  /** Writes everything that waits, in its order: something follows that nothing may be missing before. @example queue.flush() */
  flush(): void {
    for (const item of this.takeAll()) this.write(item)
  }

  /** Hands over everything that waits, in its order, without writing it. @example queue.takeAll() // => ['answer', 'output'] */
  takeAll(): Item[] {
    return this.waiting.splice(0).map(({ item }) => item)
  }
}
