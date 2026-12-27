import { setImmediate } from 'node:timers/promises'

/**
 * Waits for a state without any timer, for tests that hold `setTimeout` themselves ({@link waitUntil} would wait for them then).
 * @param read - Reads the state; what it gives first that is not falsy is returned.
 * @param description - What is waited for, named when it does not come.
 * @example await untilTrue(() => outcomes.length > 0, 'the end of the run')
 */
export async function untilTrue<Value>(
  read: () => Value,
  description: string,
): Promise<NonNullable<Value>> {
  const until = performance.now() + 20_000
  while (performance.now() < until) {
    const value = read()
    if (value) return value
    await setImmediate()
  }
  throw new Error(`Waited 20 s for ${description}.`)
}
