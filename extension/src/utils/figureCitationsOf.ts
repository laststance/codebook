import {
  citedPlaceOf,
  citedPlacesOfFigure,
  type CitedPlace,
} from './citedPlacesOfFigure'
import { isKnownFigure } from './isKnownFigure'

/** What one figure of a page cites, and the slot of the article it is drawn into. */
type FigureCitations = {
  /** The kind of the slot and the figure's id, as in `diagram:way` or `explainer:way`; the two kinds may use one id. */
  slot: string
  places: CitedPlace[]
}

/** Reads a list below a field of a manifest's value; anything else counts as an empty one. Called by {@link figureCitationsOf} and {@link diagramPlacesOf}. @example listIn({ nodes: 7 }, 'nodes') // => [] */
function listIn(owner: unknown, field: string): unknown[] {
  if (typeof owner !== 'object' || owner === null) return []
  const value: unknown = Object.entries(owner).find(
    ([name]) => name === field,
  )?.[1]
  return Array.isArray(value) ? value : []
}

/** Reads the id a figure is written with. Called by {@link figureCitationsOf}. @example idOf({ id: 'way' }) // => 'way' */
const idOf = (figure: unknown): string =>
  typeof figure === 'object' && figure !== null && 'id' in figure
    ? String(figure.id)
    : ''

/** Lists the places a diagram cites, from the `sources` of every node and every edge; what is no citation is passed over. Called by {@link figureCitationsOf}. @example diagramPlacesOf({ nodes: [{ sources: [{ path: 'src/a.ts', line: 1 }] }], edges: [] }) // => [{ path: 'src/a.ts', line: 1 }] */
const diagramPlacesOf = (diagram: unknown): CitedPlace[] =>
  [...listIn(diagram, 'nodes'), ...listIn(diagram, 'edges')]
    .flatMap((element) => listIn(element, 'sources'))
    .flatMap(citedPlaceOf)

/**
 * Lists what the figures of a Wiki page cite: its diagrams, then its Explainer Patterns.
 *
 * Of the patterns it reads every record this version can draw ({@link isKnownFigure}), whatever version their field carries: the publisher checks and draws those in a field of a newer version too. A record with a kind or a field of a newer version is printed as a notice, so it counts for nothing.
 * Called by {@link wikiPageGuideOf} for the files a page explains, and by {@link wikiSectionsOf} for the lines the section around a figure explains.
 *
 * @param page - A page of the manifest, as published.
 * @returns One entry for each figure, in the page's order, with its places, repeats included.
 * @example figureCitationsOf({ diagrams: [{ id: 'way', nodes: [{ sources: [{ path: 'src/a.ts', line: 1 }] }], edges: [] }] }) // => [{ slot: 'diagram:way', places: [{ path: 'src/a.ts', line: 1 }] }]
 */
export function figureCitationsOf(page: {
  diagrams?: unknown
  explainers?: unknown
}): FigureCitations[] {
  return [
    ...listIn(page, 'diagrams').map((diagram) => ({
      slot: `diagram:${idOf(diagram)}`,
      places: diagramPlacesOf(diagram),
    })),
    ...listIn(page.explainers, 'records').map((record) => ({
      slot: `explainer:${idOf(record)}`,
      places: isKnownFigure(record) ? citedPlacesOfFigure(record) : [],
    })),
  ]
}
