export type Harbour = { id: number; name: string; depth: number }

const HARBOURS: Harbour[] = [
  { id: 1, name: 'North quay', depth: 7 },
  { id: 2, name: 'Old mole', depth: 4 },
  { id: 3, name: 'Ferry pier', depth: 9 },
]

/** Lists the harbours that a boat of this draught can enter. */
export function harboursFor(draught: number): Harbour[] {
  const open = HARBOURS.filter(({ depth }) => depth > draught)
  return open
}

/** Looks one harbour up, as a database would. */
export async function harbourOf(id: number): Promise<Harbour | null> {
  await new Promise((done) => setTimeout(done, 5))
  const found = HARBOURS.find((harbour) => harbour.id === id) ?? null
  return found
}
