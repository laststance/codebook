const LENGTHS = [4, 3]
const SHORTEST = Math.min(...LENGTHS)

/** Tells after a look-up whether a visitor is known. */
export async function maySee(visitor: string | undefined): Promise<boolean> {
  await new Promise((done) => setTimeout(done, 5))
  const isKnown = (visitor ?? '').length >= SHORTEST
  return isKnown
}
