import type { DebugProtocol } from '@vscode/debugprotocol'

import type { OneBasedColumn, OneBasedLine } from './domainTypes'

/** Where a breakpoint stands: the real path of its file and the line the editor asked for. */
export type BreakpointPlace = {
  readonly path: string
  readonly line: OneBasedLine
}

/** What became of a breakpoint the editor asked for: it stands on a place, or it was refused with a sentence. */
type TakenBreakpoint<Place> = { readonly id: number } & (
  { readonly place: Place } | { readonly refusal: string }
)

/** A breakpoint on its place. */
type PlacedBreakpoint<Place> = {
  readonly id: number
  readonly place: Place
  /** Set for one inside the line; a line can hold several. */
  readonly column: OneBasedColumn | undefined
}

/**
 * The breakpoints the editor has in a run, each on its place in the program.
 *
 * Why it exists: the editor sends one list for each address it knows, and one file can have two (a linked package, a project opened through a link), while the program has one file and one line. So a list is replaced only by one of the same address, and breakpoints that stand on one line of one file, whatever their address or column, share the one place a debugger can pause at.
 * Used by {@link BashBreakpoints} and {@link PhpBreakpoints}; the generic is what each keeps of a place.
 *
 * @example
 * const breakpoints = new EditorBreakpoints<BreakpointPlace>()
 * breakpoints.replace('/shop/vendor/cart/Cart.php', [{ line: 12 }], ({ line }) => ({ path: '/cart/Cart.php', line })) // => [{ id: 1, place: { path: '/cart/Cart.php', line: 12 }, column: undefined }]
 */
export class EditorBreakpoints<Place extends BreakpointPlace> {
  /** Every place that holds a breakpoint, once. */
  places: readonly Place[] = []
  private readonly byAddress = new Map<string, PlacedBreakpoint<Place>[]>()
  private lastId = 0

  /**
   * Replaces the breakpoints of one address; the same file's under another address stay.
   * @param address - The file as the editor names it.
   * @param asked - Every breakpoint the editor has there.
   * @param placeOf - Finds the place of one, or says why there is none. Where a place of that path and line is known, that one is used.
   * @returns What became of each asked one, in their order. One that was there before keeps its id.
   */
  replace(
    address: string,
    asked: readonly DebugProtocol.SourceBreakpoint[],
    placeOf: (breakpoint: DebugProtocol.SourceBreakpoint) => Place | string,
  ): TakenBreakpoint<Place>[] {
    const before = this.byAddress.get(address) ?? []
    const places = [...this.places]
    const placed: PlacedBreakpoint<Place>[] = []
    const taken = asked.map((breakpoint): TakenBreakpoint<Place> => {
      const found = placeOf(breakpoint)
      if (typeof found === 'string')
        return { id: this.nextId(), refusal: found }
      const place = knownPlace(places, found)
      const { column } = breakpoint
      const own = before.find(
        (known) => known.place === place && known.column === column,
      ) ?? { id: this.nextId(), place, column }
      placed.push(own)
      return own
    })
    this.byAddress.set(address, placed)
    const all = [...this.byAddress.values()].flat()
    this.places = [...new Set(all.map(({ place }) => place))]
    return taken
  }

  /** The ids of every breakpoint on a place, those of the first address first. */
  idsOn(place: Place): number[] {
    const ids = [...this.byAddress.values()]
      .flat()
      .filter((breakpoint) => breakpoint.place === place)
      .map(({ id }) => id)
    return [...new Set(ids)]
  }

  private nextId(): number {
    return (this.lastId += 1)
  }
}

/** The one place of a path and line among those known; a new one is added to them. */
function knownPlace<Place extends BreakpointPlace>(
  places: Place[],
  found: Place,
): Place {
  const known = places.find(
    ({ path, line }) => path === found.path && line === found.line,
  )
  if (known) return known
  places.push(found)
  return found
}
