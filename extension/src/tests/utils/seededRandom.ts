/** Makes a source of numbers from 0 to 1 that a seed decides (mulberry32). Called by the writers of random sources, {@link writeSecretLines} and {@link writeSecretProgram}. @example seededRandom(1)() // the same at every run */
export function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}
