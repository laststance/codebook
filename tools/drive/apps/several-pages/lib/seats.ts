const TABLES = [
  { place: 'window', seats: 2 },
  { place: 'window', seats: 4 },
  { place: 'door', seats: 3 },
]
const NUMBERED = TABLES.flatMap(({ place, seats }) =>
  Array.from({ length: seats }, (_, index) => ({ place, number: index + 1 })),
)

/** Lists the seats at one place; the list of all is made once, as this file is loaded. */
export function seatsOf(wanted: string) {
  return NUMBERED.filter(({ place }) => place === wanted)
}
